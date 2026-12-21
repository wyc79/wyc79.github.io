"""Build the stage-2 Tencent SCF package (chat backend + server-side embedding).

Run on your own machine (needs internet):

    cd chat/functions/tencent
    python build_package.py                # e5 multilingual (the real thing)
    python build_package.py --preset minilm --python-version 311   # CI/testing

Does four things:
1. Downloads Xenova/multilingual-e5-small (ONNX + tokenizer, ~135MB) from
   huggingface.co, falling back to hf-mirror.com — into chat/models/... so
   `python scripts/build_index.py --model e5` can rebuild the retrieval
   corpus with the SAME model the function serves.
2. Downloads Linux wheels for onnxruntime/tokenizers/numpy matching the SCF
   runtime (Python 3.10, manylinux) — regardless of your local OS.
3. Assembles index.py + scf_bootstrap + roles.json + model/ + deps + the
   retrieval corpus (chat/data/chunks_{preset}.json, bundled as chunks.json)
   and gate vectors (chat/data/gate_en_minilm.json /
   chat/data/gate_zh_bge.json, bundled under those same names — see
   chat/README.md's file-layout table).
4. Writes tencent-function-e5.zip (~160-200MB, under SCF's 350MB direct
   upload limit), with scf_bootstrap's executable bit set even on Windows.
"""

import argparse
import datetime
import hashlib
import json
import shutil
import subprocess
import sys
import urllib.request
import zipfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
CHAT = HERE.parents[1]
HOSTS = ["https://huggingface.co", "https://hf-mirror.com"]
MODEL_FILES = [
    "config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "onnx/model_quantized.onnx",
]
PRESETS = {
    "e5": {"repo": "Xenova/multilingual-e5-small", "query_prefix": "query: "},
    "minilm": {"repo": "Xenova/all-MiniLM-L6-v2", "query_prefix": ""},
}


def chunks_source_path(preset_name: str) -> Path:
    """Where build_index() writes the retrieval corpus for `preset_name` --
    Settings.resolve_chunks_path()'s own DEFAULT derivation
    (chat/data/chunks_{model_preset}.json), reproduced here so this
    stdlib-only script doesn't need to import portfolio_rag to compute it.
    Does not account for an operator explicitly overriding
    RAG_CHUNKS_PATH away from the default (nothing in this repo's
    .env/.env.example ever does) -- a documented gap, not silently papered
    over: that override exists for test isolation (see
    tests/test_index_builder.py's tiny_site fixture), not as a supported
    production knob."""
    return CHAT / "data" / f"chunks_{preset_name}.json"


def chunks_preset_status(chunks_file: Path, preset_name: str) -> tuple[bool, str | None]:
    """Whether chat/data/chunks_{preset_name}.json (if present) is safe to
    bundle for `preset_name` -- i.e. was built with a matching model_preset.
    Factored out of build_zip so it's unit-testable without needing real
    model/wheel files (Task 29 fix round 1 review: this check used to not
    exist at all, so a stale chunks file left over from a DIFFERENT preset's
    build got bundled unconditionally -- silently, since index.py's
    rank_chunks can't tell "wrong embedding space" apart from "no good
    match" once vectors are just numbers).

    Returns (ok, reason). ok=True means bundle it. ok=False + reason=None
    means the file is simply missing (nothing to explain). ok=False +
    a reason means it exists but doesn't match -- the caller should warn
    with that reason.
    """
    if not chunks_file.exists():
        return False, None
    payload = json.loads(chunks_file.read_text(encoding="utf-8"))
    chunks_preset = payload.get("model_preset")
    if chunks_preset != preset_name:
        # chunks_file.name, not a path computed relative to CHAT: the caller
        # may pass an arbitrary path (tests do, from tmp_path), which
        # .relative_to() would raise on.
        return False, (
            f"{chunks_file.name} was built with model_preset={chunks_preset!r}, "
            f"not {preset_name!r}"
        )
    # model_preset alone is NOT enough to identify a retrieval corpus. Every
    # build_index.py output carries it, including chat/data/meta.json -- which
    # sits right beside chunks_e5.json, also says "model_preset": "e5", and has
    # no `chunks` key at all. Bundling meta.json under the name chunks.json
    # therefore used to clear this guard, and index.py then loaded it as a
    # zero-row matrix that reported itself as working (see _load_index there).
    # Require what actually makes the file a retrieval corpus.
    chunks = payload.get("chunks")
    if not isinstance(chunks, list) or not chunks:
        return False, (
            f"{chunks_file.name} declares model_preset={chunks_preset!r} but carries no "
            f"chunks -- it is not a retrieval corpus (chat/data/meta.json also carries a "
            f"model_preset; bundling it as chunks.json would 503 /chat at best)"
        )
    return True, None


def git_short_sha() -> str:
    try:
        out = subprocess.run(["git", "rev-parse", "--short", "HEAD"],
                             cwd=HERE, capture_output=True, text=True)
        if out.returncode == 0 and out.stdout.strip():
            return out.stdout.strip()
    except Exception:
        pass
    return "nogit"


def make_build_info(preset: str, version: str | None) -> dict:
    """A dated, versioned stamp bundled into the package as build_info.json.
    code_sha is a hash of the exact index.py shipped, so a running function can
    be compared against local source without trusting the zip's filename."""
    now = datetime.datetime.now(datetime.timezone.utc)
    date = now.strftime("%Y%m%d")
    sha = git_short_sha()
    code_sha = hashlib.sha256((HERE / "index.py").read_bytes()).hexdigest()[:12]
    return {
        "version": version or date,
        "preset": preset,
        "build_id": f"{preset}-{date}-{sha}",
        "built_at": now.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "git_sha": sha,
        "code_sha": code_sha,
    }


def download_model(repo: str, dest: Path) -> None:
    for rel in MODEL_FILES:
        target = dest / rel
        if target.exists() and target.stat().st_size > 0:
            print(f"  have {rel}")
            continue
        target.parent.mkdir(parents=True, exist_ok=True)
        last_err = None
        for host in HOSTS:
            url = f"{host}/{repo}/resolve/main/{rel}"
            try:
                print(f"  fetching {url}")
                with urllib.request.urlopen(url, timeout=60) as res, open(target, "wb") as out:
                    shutil.copyfileobj(res, out, length=1 << 20)
                last_err = None
                break
            except Exception as err:  # try next mirror
                last_err = err
                print(f"    failed ({err}); trying next mirror")
        if last_err:
            raise SystemExit(f"could not download {rel}: {last_err}")


def download_wheels(py_version: str, wheel_dir: Path) -> list[Path]:
    wheel_dir.mkdir(parents=True, exist_ok=True)
    options = [
        "--dest", str(wheel_dir),
        "--python-version", py_version,
        "--implementation", "cp",
        "--only-binary", ":all:",
        "--no-deps",
    ]
    for platform in ("manylinux_2_28_x86_64", "manylinux_2_27_x86_64", "manylinux2014_x86_64"):
        options += ["--platform", platform]

    def pip_download(packages: list[str], required: bool) -> None:
        cmd = [sys.executable, "-m", "pip", "download", *packages, *options]
        subprocess.run(cmd, check=required)

    pip_download(["onnxruntime", "tokenizers>=0.15,<1.0", "numpy"], required=True)
    # onnxruntime's own runtime deps (--no-deps skips them; pure-python, small)
    pip_download(
        ["coloredlogs", "flatbuffers", "packaging", "protobuf", "sympy", "humanfriendly", "mpmath"],
        required=False,
    )
    return _newest_per_distribution(sorted(wheel_dir.glob("*.whl")))


def _wheel_version(path: Path) -> tuple:
    """Sort key from a wheel filename's version segment.

    Wheel names are {distribution}-{version}(-{build})?-{py}-{abi}-{platform},
    so the version is always the second dash-separated field. Numeric segments
    compare as ints and anything else falls back to its string, which orders
    a plain "1.2.3" correctly and never raises on a prerelease suffix.
    """
    parts = path.name.split("-")
    version = parts[1] if len(parts) > 1 else ""
    return tuple(int(p) if p.isdigit() else p for p in version.split("."))


def _newest_per_distribution(wheels: list[Path]) -> list[Path]:
    """One wheel per distribution, highest version.

    _wheels/ is a download cache pip only ever ADDS to -- it prints "File was
    already downloaded" for a hit and never prunes the version it replaced. A
    plain glob therefore packs every version it has ever resolved. That is not
    theoretical: a build shipped packaging 26.2 and 26.3 together, and the zip
    carried 21 duplicated entries whose contents genuinely differed
    (packaging/__init__.py at two different CRCs). Which one an extractor keeps
    is its own business, so the deployed function had 21 ambiguous files.

    zipfile warns about each duplicate, but a 163 MB build prints enough that
    twenty warnings scroll past -- which is how this shipped unnoticed.
    """
    newest: dict[str, Path] = {}
    for w in wheels:
        dist = w.name.split("-")[0]
        if dist not in newest or _wheel_version(w) > _wheel_version(newest[dist]):
            newest[dist] = w
    dropped = sorted(set(wheels) - set(newest.values()))
    for w in dropped:
        print(f"  superseded, not packaged: {w.name}")
    return sorted(newest.values())


def build_zip(preset: dict, preset_name: str, model_src: Path, wheels: list[Path], out_zip: Path,
              gate_models: dict[str, Path] | None = None, build_info: dict | None = None) -> None:
    with zipfile.ZipFile(out_zip, "w", zipfile.ZIP_DEFLATED) as zf:
        # code + fresh roles fallback
        zf.write(HERE / "index.py", "index.py")
        # build stamp: index.py reads this at startup and logs build_id on
        # every line, so SCF logs say which build produced them.
        if build_info is not None:
            zf.writestr("build_info.json", json.dumps(build_info, ensure_ascii=False, indent=2))
        roles = (CHAT / "data" / "roles.json").read_text(encoding="utf-8")
        zf.writestr("roles.json", roles)
        # scf_bootstrap with the executable bit, portable across build OSes
        bootstrap = (HERE / "scf_bootstrap").read_text(encoding="utf-8").replace("\r\n", "\n")
        info = zipfile.ZipInfo("scf_bootstrap")
        info.external_attr = 0o755 << 16
        zf.writestr(info, bootstrap)
        # retrieval model
        for rel in MODEL_FILES:
            zf.write(model_src / rel, f"model/{rel}")
        # gate model(s) + gate vectors (server-side off-topic gate). Task 29
        # Part 2: gate_en_minilm.json and gate_zh_bge.json are already
        # complete, single-language gate specs on their own (chat/data/'s
        # "one file, one job" split) -- bundle each under its own real name,
        # alongside its matching model directory, instead of the old combined
        # gate_vectors.json.
        for dir_name, src in (gate_models or {}).items():
            for rel in MODEL_FILES:
                zf.write(src / rel, f"{dir_name}/{rel}")
        gate_files = {"gate_model": "gate_en_minilm.json", "gate_model_zh": "gate_zh_bge.json"}
        for dir_name in (gate_models or {}):
            gate_vectors_file = CHAT / "data" / gate_files[dir_name]
            if gate_vectors_file.exists():
                zf.write(gate_vectors_file, gate_files[dir_name])
        # Retrieval corpus (Task 29): index.py loads this at startup (as
        # chunks.json, its zip-internal name) and retrieves from it directly
        # instead of trusting client-sent contexts. Bundled ONLY when
        # chunks_preset_status() confirms it matches the preset being
        # packaged right now -- see that function's docstring for why this
        # check exists. Not packaged (missing, older zip build, or a preset
        # mismatch) -> /chat returns 503 at runtime -- see index.py's
        # _load_index(), which also independently re-checks this (defense in
        # depth: a zip can be assembled by hand, without going through this
        # function).
        chunks_file = chunks_source_path(preset_name)
        ok, reason = chunks_preset_status(chunks_file, preset_name)
        if ok:
            zf.write(chunks_file, "chunks.json")
        elif reason:
            print(
                f"  WARNING: {reason} -- NOT bundling it. /chat will 503 "
                f"(\"retrieval not available\") until a matching retrieval "
                f"corpus is rebuilt and packaged. Run: cd chat && python "
                f"scripts/build_index.py --model {preset_name}"
            )
        else:
            print(f"  WARNING: {chunks_file.relative_to(CHAT)} not found -- "
                  f"/chat will 503 (\"retrieval not available\") until one is built.")
        # dependencies, extracted wheel contents at package root
        for wheel in wheels:
            with zipfile.ZipFile(wheel) as wz:
                for name in wz.namelist():
                    if name.endswith("/"):
                        continue
                    zf.writestr(name, wz.read(name))
    print(f"\nwrote {out_zip}  ({out_zip.stat().st_size / 1e6:.1f} MB)")
    if out_zip.stat().st_size > 350e6:
        raise SystemExit("package exceeds SCF's 350MB direct-upload limit")


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--preset", choices=list(PRESETS), default="e5")
    ap.add_argument("--python-version", default="310", help="SCF runtime ABI (310 for Python 3.10)")
    ap.add_argument("--version", default=None,
                    help="build version label (default: UTC build date, e.g. 20260721)")
    args = ap.parse_args()
    preset = PRESETS[args.preset]

    build_info = make_build_info(args.preset, args.version)
    print(f"[build] {build_info['build_id']}  built_at={build_info['built_at']}  "
          f"code_sha={build_info['code_sha']}")

    model_dir = CHAT / "models" / preset["repo"]
    print(f"[1/4] model {preset['repo']} -> {model_dir}")
    download_model(preset["repo"], model_dir)

    # If the zh gate corpus has content, its model must exist BEFORE the
    # index build (which embeds + calibrates it). Empty corpus = zh gate off.
    # zh corpus lives in the shared knowledge/ folder as about_zh.md (English
    # is about_en.md); match *_zh.md so we never trip on the English file.
    zh_corpus_dir = CHAT / "knowledge"
    zh_wanted = args.preset == "e5" and any(
        line.startswith("## ")
        for md in zh_corpus_dir.glob("*_zh.md")
        for line in md.read_text(encoding="utf-8").splitlines()
    )
    if zh_wanted:
        download_model("Xenova/bge-small-zh-v1.5", CHAT / "models" / "Xenova" / "bge-small-zh-v1.5")

    print(f"[2/4] rebuild index with --model {args.preset} (also calibrates + writes gate vectors)")
    subprocess.run(
        [sys.executable, str(CHAT / "scripts" / "build_index.py"), "--model", args.preset],
        check=True, cwd=CHAT,
    )

    # Server-side gate artifacts (e5 delegates gating to MiniLM; a zh gate is
    # bundled too if build_index enabled one — see knowledge/about_zh.md).
    # Task 29 Part 2: one gate file per language now (gate_en_minilm.json
    # committed, gate_zh_bge.json gitignored) instead of a single combined
    # gate_vectors.json with per-language keys -- check each file's own
    # existence directly.
    gate_models: dict[str, Path] = {}
    gate_en_file = CHAT / "data" / "gate_en_minilm.json"
    gate_zh_file = CHAT / "data" / "gate_zh_bge.json"
    if gate_en_file.exists() and args.preset == "e5":
        gate_models["gate_model"] = CHAT / "models" / "Xenova" / "all-MiniLM-L6-v2"
        if gate_zh_file.exists():
            zh_dir = CHAT / "models" / "Xenova" / "bge-small-zh-v1.5"
            download_model("Xenova/bge-small-zh-v1.5", zh_dir)
            gate_models["gate_model_zh"] = zh_dir
        # Echo each gate the index build wrote (en is always present; zh only
        # when its calibration separated) so the package log is self-describing.
        for lang, gate_file in (("en", gate_en_file), ("zh", gate_zh_file)):
            if gate_file.exists():
                spec = json.loads(gate_file.read_text(encoding="utf-8"))
                print(f"  gate[{lang}]: {spec['gate_stat']} >= {spec['gate_threshold']}")
            else:
                print(f"  gate[{lang}]: not built (dormant)")

    print(f"[3/4] linux wheels for cp{args.python_version}")
    wheels = download_wheels(args.python_version, HERE / "_wheels")
    print("  " + "\n  ".join(w.name for w in wheels))

    out = HERE / f"tencent-function-{args.preset}.zip"
    print(f"[4/4] packaging -> {out.name} (gates: {sorted(gate_models) or 'none'})")
    build_zip(preset, args.preset, model_dir, wheels, out, gate_models, build_info)

    # Next-steps ORDER IS LOAD-BEARING, and this block is the only place some
    # operators see it: this script's own docstring documents direct
    # invocation (cd chat/functions/tencent && python build_package.py), so
    # that path never prints build.py's warning. Same wording as build.py's
    # Next: block deliberately -- when the two disagree, one of them is
    # telling someone to break live chat.
    #
    # The old step 1 ("rebuild index: ... build_index.py --model ...") was
    # removed: [2/4] above already ran exactly that command, so it told the
    # operator to redo a step this tool had just performed.
    print(json.dumps({
        "build": build_info["build_id"],
        "next": [
            f"REDEPLOY THE FUNCTION FIRST: console 本地上传zip包 -> {out.name}; 内存 1024MB;"
            " 初始化超时 120s; env add MODEL_DIR=model, QUERY_PREFIX='"
            + preset["query_prefix"] + "'",
            f"THEN commit the rebuilt chat/data/chunks_{args.preset}.json (+ gate_en_minilm.json"
            " when e5, + meta.json/roles.json) and publish the site",
            "order matters: the widget's /chat sends no `contexts` and an OLD deployed"
            " function 400s without it -- publishing the site first costs every visitor"
            " the LLM answer (the widget catches the failure and drops to its offline"
            " search path) until the function catches up",
        ]
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
