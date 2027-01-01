// Pictures of a page, taken with the browser engine that every Mac has:
// osascript -l JavaScript webkit.js <url> <width> <height> <screens> <folder>
// One picture per screen from where the page opens down, as 1.png, 2.png …; says how many screens the page has.
ObjC.import('WebKit');
ObjC.import('AppKit');
// eslint-disable-next-line no-unused-vars -- osascript calls it
function run([url, width, height, screens, folder]) {
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
  const config = $.WKWebViewConfiguration.alloc.init;
  config.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore; // it leaves nothing behind
  const [w, h] = [Number(width), Number(height)];
  const view = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, w, h), config);
  // a page is only drawn in a window; this one is off every screen
  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(-20000, -20000, w, h), 0, $.NSBackingStoreBuffered, false);
  window.contentView = view;
  const wait = (s) => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(s));
  const ask = (script) => {
    let got;
    view.evaluateJavaScriptCompletionHandler(script, (value) => (got = { value: value && !value.isNil() ? ObjC.unwrap(value) : null }));
    for (let i = 0; i < 50 && !got; i++) wait(0.1);
    return got ? Number(got.value) : 0;
  };
  const shoot = (file) => {
    let done = '';
    view.takeSnapshotWithConfigurationCompletionHandler($.WKSnapshotConfiguration.alloc.init, (image) => {
      if (!image || image.isNil()) return void (done = 'nothing');
      const bits = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
      done = bits.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(file, true) ? 'ok' : 'not written';
    });
    for (let i = 0; i < 100 && !done; i++) wait(0.1);
    if (done !== 'ok') throw new Error(done || 'no answer');
  };
  view.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString(url)));
  for (let i = 0; i < 150 && (view.loading || i < 5); i++) wait(0.1);
  wait(1.2); // what a page fetches and draws by itself, and the way back to where the user was
  shoot(`${folder}/1.png`);
  if (Number(screens) < 2) return '1';
  const all = Math.max(1, Math.ceil((ask('document.documentElement.scrollHeight') - 1) / h));
  for (let n = 2; n <= Math.min(all, Number(screens)); n++) {
    ask(`scrollTo({ left: 0, top: ${(n - 1) * h}, behavior: 'instant' }); 1`);
    wait(0.5); // what comes in as it is scrolled to
    shoot(`${folder}/${n}.png`);
  }
  return String(all);
}
