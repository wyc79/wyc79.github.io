// Runs Skill Jam's level checks off the page's thread, so editing never
// freezes while a search runs. Each request carries an id; the editor keeps
// only the answer to its latest request.
/* global importScripts */
importScripts('core.js', 'level.js', 'sources.js', 'solver.js');

self.onmessage = function (e) {
  var msg = e.data || {};
  var result;
  try {
    result = self.SkillJam.checkLevel(msg.doc);
  } catch (err) {
    result = { errors: ['check failed: ' + (err && err.message ? err.message : String(err))], capacity: [], verdict: null };
  }
  self.postMessage({ id: msg.id, result: result });
};
