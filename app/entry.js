// What the app's program runs: Clauto (main.js), or only its desktop widget when the app starts itself for that
// (widget.js). Neither is loaded for the other: both set up the whole program as they load.
if (process.argv.includes('--clauto-mode=widget')) await import('../desktop/main.js');
else await import('./main.js');
