import XCTest
@testable import XSOACore

final class XSOACoreTests: XCTestCase {
    func testVersion() {
        XCTAssertFalse(XSOA.version.isEmpty)
    }

    func testSHA256KnownVector() {
        XCTAssertEqual(SHA256.hash("abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad")
        XCTAssertEqual(SHA256.hash(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855")
    }

    func testINIRoundTrip() {
        var ini = INIDocument(text: "[Setting]\r\nspotify_path = C:/Spotify\r\n")
        XCTAssertEqual(ini.value(section: "Setting", key: "spotify_path"), "C:/Spotify")
        ini.setValue(section: "Setting", key: "spotify_launch_flags", value: "--no-pings")
        XCTAssertTrue(ini.text().contains("spotify_launch_flags = --no-pings"))
    }

    func testEmbeddedRuntimeMatchesSource() throws {
        let testURL = URL(fileURLWithPath: #filePath)
        let repo = testURL
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
            .deletingLastPathComponent()
        let source = try String(contentsOf: repo.appendingPathComponent("src/runtime/xsoa-runtime.js"), encoding: .utf8)
        XCTAssertEqual(Patches.runtimeSource, source)
    }

    func testAllDefaultPatchesTransformFixtures() {
        let index = #"<head><script defer src='extensions/marketplace/extension.js'></script><link rel="preconnect" href="https://pixel.spotify.com"></head><body></body>"#
        let ubi = #"startObserver(){let a=1}stopObserver(){}"#
        let lottie = #"if(!u.current)return()=>{};a.current?.destroy();let e=a.current=o().loadAnimation({...i,container:u.current,renderer:"svg"});return e.addEventListener("complete",r),()=>{e.removeEventListener("complete",r),e.destroy()}"#
        let snapshot = #"n.O(0,[7207],()=>{[2457,3142,6725,9914,1242,4694,6530,6787,4406,1389,8299,4851,846,1498,1723].map(n.E)},5);"#
        let modules = [
            #"ensurePolling(){this.pollForVisibleElements||(this.pollForVisibleElements=setInterval(()=>{if(0===this._targetToAbsoluteLocation.size){clearInterval(this.pollForVisibleElements),this.pollForVisibleElements=void 0;return}this.checkForElementMeetCriteria()},1e3))}"#,
            #"addToObservableEntities(e){return old()}flushAndRestartSegments(){}"#,
            #"class r{static listeners=[];static intervalId=null;static previousFocus=!1;static kPollTimeout=500;static reset(){r.listeners=[],r.previousFocus=!1,r.intervalId&&(clearInterval(r.intervalId),r.intervalId=null)}static maybeStartPolling(){null===r.intervalId&&(r.intervalId=setInterval(r.checkFocusState,r.kPollTimeout))}static maybeStopPolling(){r.intervalId&&0===r.listeners.length&&(clearInterval(r.intervalId),r.intervalId=null)}static addFocusListener(e){e.onFocusChanged(document.hasFocus()),r.listeners.push(e),r.maybeStartPolling()}static removeFocusListener(e){r.listeners=r.listeners.filter(t=>t!==e),r.maybeStopPolling()}static checkFocusState=()=>{let e=document.hasFocus();e!==r.previousFocus&&(r.previousFocus=e,r.listeners.forEach(t=>{t.onFocusChanged(e)}))}}class n{listeners;"#,
            #"de32132fc06e4b28965ecf25332c3a25 tx=(e,t,i={},r,n)=>{try{let a;"#,
            #"function I(e){var t=S(e),i=t.overflow,r=t.overflowX,n=t.overflowY;return/auto|scroll|overlay|hidden/.test(i+n+r)}"#,
            #"if("number"==typeof t){let e=t?T:g,i=t?S:_;return r=>{let n=e(()=>r(),t);return()=>{i(n)}}}return t&&t._"#,
            #"let r,n,a,o,s,l,c=i(18208).Zq,u=(r=[],n=0,a=e=>{e()},o=e=>{e()},s=c,{batch:e=>{let t;n++;try{t=e()}finally{let e;--n||(e=r,r=[],e.length&&s(()=>{o(()=>{e.forEach(e=>{a(e)})})}))}return t},batchCalls:e=>(...t)=>{l(()=>{e(...t)})},schedule:l=e=>{n?r.push(e):s(()=>{a(e)})},setNotifyFunction:e=>{a=e},setBatchNotifyFunction:e=>{o=e},setScheduler:e=>{s=e}});"#,
            #"new MutationObserver(e=>{for(let t of e)if("childList"===t.type&&![...d,...p].some(e=>e.contains(t.target)))for(let e of t.addedNodes)(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===e.dataset.liveAnnouncer||"true"===e.dataset.reactAriaTopLayer)?d.add(e):e instanceof Element&&h(e)})"#,
            #"new MutationObserver(e=>{for(let i of e)if("childList"===i.type&&i.target.isConnected&&![...l,...c].some(e=>J(e,i.target)))for(let e of i.addedNodes){var t;(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===(t=e).dataset.liveAnnouncer||void 0!==t.dataset.reactAriaTopLayer)?l.add(e):e instanceof Element&&d(e)}})"#,
            #"var L=new MessageChannel,k=L.port2;L.port1.onmessage=P,o=function(){k.postMessage(null)}"#,
        ].joined(separator: "\n")
        let fixtures = ["index.html": index, "ubi-highlighting.js": ubi, "lottie-animation.js": lottie, "xpui-snapshot.js": snapshot, "xpui-modules.js": modules]

        var missing: [String] = []
        for patch in Patches.all where patch.enabledByDefault {
            guard let text = fixtures[patch.target], patch.transform(text) != nil else {
                missing.append(patch.id)
                continue
            }
        }
        XCTAssertTrue(missing.isEmpty, "transforms failed: \(missing.joined(separator: ", "))")
    }

    func testFlagsApplyPreservesOtherKeys() throws {
        let dir = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("xsoa-flags-test-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let config = dir.appendingPathComponent("config-xpui.ini")
        try "[Setting]\r\nspotify_path = C:/Spotify\r\nspotify_launch_flags = --no-pings\r\nother = keep\r\n".write(to: config, atomically: true, encoding: .utf8)
        let result = try Flags.apply(configURL: config, backupDir: dir.appendingPathComponent("backup"))
        let text = try String(contentsOf: config, encoding: .utf8)
        XCTAssertTrue(result.flags.contains("--no-pings"))
        XCTAssertTrue(result.flags.contains("--disable-crash-reporting"))
        XCTAssertTrue(text.contains("other = keep"))
        XCTAssertFalse(text.contains("--no-pings\r"))
        XCTAssertTrue(Flags.restore(configURL: config, backupDir: dir.appendingPathComponent("backup")))
        let restored = try String(contentsOf: config, encoding: .utf8)
        XCTAssertTrue(restored.contains("spotify_launch_flags = --no-pings"))
    }

    func testVersionCompare() {
        XCTAssertEqual(Updater.compareVersions("v1.7.0", "1.6.9"), 1)
        XCTAssertEqual(Updater.compareVersions("1.7.0", "v1.7.0"), 0)
        XCTAssertEqual(Updater.compareVersions("0.9.9", "1.0.0"), -1)
    }
}
