// A picture of a page, taken with the browser engine that every Mac has: osascript -l JavaScript webkit.js <url> <width> <height> <file>
ObjC.import('WebKit');
ObjC.import('AppKit');
// eslint-disable-next-line no-unused-vars -- osascript calls it
function run([url, width, height, file]) {
  $.NSApplication.sharedApplication.setActivationPolicy($.NSApplicationActivationPolicyProhibited);
  const config = $.WKWebViewConfiguration.alloc.init;
  config.websiteDataStore = $.WKWebsiteDataStore.nonPersistentDataStore; // it leaves nothing behind
  const [w, h] = [Number(width), Number(height)];
  const view = $.WKWebView.alloc.initWithFrameConfiguration($.NSMakeRect(0, 0, w, h), config);
  // a page is only drawn in a window; this one is off every screen
  const window = $.NSWindow.alloc.initWithContentRectStyleMaskBackingDefer($.NSMakeRect(-20000, -20000, w, h), 0, $.NSBackingStoreBuffered, false);
  window.contentView = view;
  const wait = (s) => $.NSRunLoop.currentRunLoop.runUntilDate($.NSDate.dateWithTimeIntervalSinceNow(s));
  view.loadRequest($.NSURLRequest.requestWithURL($.NSURL.URLWithString(url)));
  for (let i = 0; i < 150 && (view.loading || i < 5); i++) wait(0.1);
  wait(1.2); // what a page fetches and draws by itself, and the way back to where the user was
  let done = '';
  view.takeSnapshotWithConfigurationCompletionHandler($.WKSnapshotConfiguration.alloc.init, (image) => {
    if (!image || image.isNil()) return void (done = 'nothing');
    const bits = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
    done = bits.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $({})).writeToFileAtomically(file, true) ? 'ok' : 'not written';
  });
  for (let i = 0; i < 100 && !done; i++) wait(0.1);
  if (done !== 'ok') throw new Error(done || 'no answer');
}
