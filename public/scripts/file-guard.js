// Classic (non-module) script so it also runs when the page is opened directly
// from the filesystem, where ES modules are blocked by CORS. It only activates
// on file:// and tells the user how to run the app properly.
if (location.protocol === 'file:') {
  document.addEventListener('DOMContentLoaded', function () {
    var main = document.getElementById('main');
    if (!main) return;
    var note = document.createElement('p');
    note.className = 'noscript-message';
    note.textContent = 'This page must be served by the project server to reach the weather API. Run "npm start" in the project folder, then open http://127.0.0.1:3000 instead of the file directly.';
    main.insertBefore(note, main.firstChild);
  });
}
