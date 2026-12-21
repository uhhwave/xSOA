import Foundation

public enum PatchRisk: String, Codable {
    case low
    case medium
    case experimental
}

public struct PatchResult {
    public var content: String
    public var extraFiles: [String: String] = [:]

    public init(content: String, extraFiles: [String: String] = [:]) {
        self.content = content
        self.extraFiles = extraFiles
    }
}

public struct Patch {
    public let id: String
    public let description: String
    public let risk: PatchRisk
    public let enabledByDefault: Bool
    public let target: String
    public let transform: (String) -> PatchResult?

    public init(
        id: String,
        description: String,
        risk: PatchRisk,
        enabledByDefault: Bool,
        target: String,
        transform: @escaping (String) -> PatchResult?
    ) {
        self.id = id
        self.description = description
        self.risk = risk
        self.enabledByDefault = enabledByDefault
        self.target = target
        self.transform = transform
    }
}

private func withMarkers(_ code: String) -> String {
    "<!-- xsoa:start -->\n\(code)\n<!-- xsoa:end -->"
}

private func replaceRegex(_ pattern: String, in text: String, with template: String) -> String? {
    guard let regex = try? NSRegularExpression(pattern: pattern) else { return nil }
    let range = NSRange(text.startIndex..., in: text)
    let next = regex.stringByReplacingMatches(in: text, range: range, withTemplate: template)
    return next == text ? nil : next
}

public enum Patches {
    public static let runtimeSource: String = {
        guard let url = Bundle.module.url(forResource: "xsoa-runtime", withExtension: "js"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return "" }
        return text
    }()

    public static let all: [Patch] = [
        Patch(
            id: "runtime-shim",
            description: "Inject the xSOA runtime before Spotify boots",
            risk: .low,
            enabledByDefault: true,
            target: "index.html"
        ) { content in
            if content.contains("xsoa-runtime.js") || !content.contains("<head>") { return nil }
            return PatchResult(
                content: content.replacingOccurrences(
                    of: #"<head>"#,
                    with: #"<head><script src='xsoa-runtime.js'></script>"#
                ),
                extraFiles: ["xsoa-runtime.js": runtimeSource]
            )
        },
        Patch(
            id: "lazy-marketplace-extension",
            description: "Defer Marketplace extension script until the page is idle",
            risk: .low,
            enabledByDefault: true,
            target: "index.html"
        ) { content in
            let tag = #"<script defer src='extensions/marketplace/extension.js'></script>"#
            guard content.contains(tag) else { return nil }
            let loader = withMarkers(#"""
<script>
window.addEventListener('load', function () {
  function inject() {
    if (document.querySelector('script[data-xsoa-marketplace]')) return;
    var s = document.createElement('script');
    s.src = 'extensions/marketplace/extension.js';
    s.dataset.xsoaMarketplace = '1';
    document.body.appendChild(s);
  }
  if (window.requestIdleCallback) requestIdleCallback(inject, { timeout: 1200 });
  else setTimeout(inject, 250);
});
</script>
"""#)
            return PatchResult(content: content.replacingOccurrences(of: tag, with: loader))
        },
        Patch(
            id: "disable-ubi-observer",
            description: "Stop the UBI highlight MutationObserver from rescanning the React tree",
            risk: .medium,
            enabledByDefault: true,
            target: "ubi-highlighting.js"
        ) { content in
            guard let next = replaceRegex(
                #"startObserver\(\)\{[\s\S]*?\}stopObserver\(\)\{"#,
                in: content,
                with: "startObserver(){}stopObserver(){"
            ) else { return nil }
            return PatchResult(content: next)
        },
        Patch(
            id: "disable-ubi-impression-polling",
            description: "Stop UBI impression polling and per-element observers",
            risk: .low,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let from = #"ensurePolling(){this.pollForVisibleElements||(this.pollForVisibleElements=setInterval(()=>{if(0===this._targetToAbsoluteLocation.size){clearInterval(this.pollForVisibleElements),this.pollForVisibleElements=void 0;return}this.checkForElementMeetCriteria()},1e3))}"#
            guard content.contains(from) else { return nil }
            var next = content.replacingOccurrences(of: from, with: "ensurePolling(){}")
            guard let observe = replaceRegex(
                #"addToObservableEntities\(e\)\{[\s\S]*?\}flushAndRestartSegments\(\)\{"#,
                in: next,
                with: "addToObservableEntities(e){return()=>{}}flushAndRestartSegments(){"
            ) else { return nil }
            next = observe
            return PatchResult(content: next)
        },
        Patch(
            id: "focus-events-not-polling",
            description: "Replace 500 ms hasFocus polling with focus/blur/visibility events",
            risk: .low,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let from = #"class r{static listeners=[];static intervalId=null;static previousFocus=!1;static kPollTimeout=500;static reset(){r.listeners=[],r.previousFocus=!1,r.intervalId&&(clearInterval(r.intervalId),r.intervalId=null)}static maybeStartPolling(){null===r.intervalId&&(r.intervalId=setInterval(r.checkFocusState,r.kPollTimeout))}static maybeStopPolling(){r.intervalId&&0===r.listeners.length&&(clearInterval(r.intervalId),r.intervalId=null)}static addFocusListener(e){e.onFocusChanged(document.hasFocus()),r.listeners.push(e),r.maybeStartPolling()}static removeFocusListener(e){r.listeners=r.listeners.filter(t=>t!==e),r.maybeStopPolling()}static checkFocusState=()=>{let e=document.hasFocus();e!==r.previousFocus&&(r.previousFocus=e,r.listeners.forEach(t=>{t.onFocusChanged(e)}))}}class n{listeners;"#
            let to = #"class r{static listeners=[];static intervalId=null;static previousFocus=!1;static onFocusEvent=()=>r.checkFocusState();static stopEvents(){r.intervalId&&(r.intervalId=null,window.removeEventListener("focus",r.onFocusEvent),window.removeEventListener("blur",r.onFocusEvent),document.removeEventListener("visibilitychange",r.onFocusEvent))}static reset(){r.listeners=[],r.previousFocus=!1,r.stopEvents()}static maybeStartPolling(){null===r.intervalId&&(r.intervalId=1,r.previousFocus=document.hasFocus(),window.addEventListener("focus",r.onFocusEvent),window.addEventListener("blur",r.onFocusEvent),document.addEventListener("visibilitychange",r.onFocusEvent),r.checkFocusState())}static maybeStopPolling(){r.intervalId&&0===r.listeners.length&&r.stopEvents()}static addFocusListener(e){e.onFocusChanged(document.hasFocus()),r.listeners.push(e),r.maybeStartPolling()}static removeFocusListener(e){r.listeners=r.listeners.filter(t=>t!==e),r.maybeStopPolling()}static checkFocusState=()=>{let e=document.hasFocus();e!==r.previousFocus&&(r.previousFocus=e,r.listeners.forEach(t=>{t.onFocusChanged(e)}))}}class n{listeners;"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "lottie-pause-offscreen",
            description: "Pause SVG Lottie animations while offscreen, hidden or unfocused",
            risk: .low,
            enabledByDefault: true,
            target: "lottie-animation.js"
        ) { content in
            let from = #"if(!u.current)return()=>{};a.current?.destroy();let e=a.current=o().loadAnimation({...i,container:u.current,renderer:"svg"});return e.addEventListener("complete",r),()=>{e.removeEventListener("complete",r),e.destroy()}"#
            let to = #"if(!u.current)return()=>{};a.current?.destroy();let s=!1!==i.autoplay,e=a.current=o().loadAnimation({...i,autoplay:!1,container:u.current,renderer:"svg"}),v=!0,h=!1,p=!1;let f=()=>{if(!e)return;let t=s&&v&&!h&&!document.hidden&&document.hasFocus();if(t===p)return;p=t;try{t?e.play():e.pause()}catch(x){}};let m=()=>{h=!0,f(),r()};e.addEventListener("complete",m);let y=null;if(typeof IntersectionObserver=="function"){v=!1,y=new IntersectionObserver(t=>{let i=t[t.length-1];v=!!(i&&i.isIntersecting),f()},{threshold:0}),y.observe(u.current)}let g=()=>{f()};document.addEventListener("visibilitychange",g),window.addEventListener("focus",g),window.addEventListener("blur",g),f();return()=>{y&&y.disconnect(),document.removeEventListener("visibilitychange",g),window.removeEventListener("focus",g),window.removeEventListener("blur",g),e.removeEventListener("complete",m),e.destroy()}"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "strip-telemetry-preconnects",
            description: "Drop pixel preconnect hints from index.html",
            risk: .low,
            enabledByDefault: true,
            target: "index.html"
        ) { content in
            guard let next = replaceRegex(
                #"<link\b[^>]*href=["']https?://(?:pixel|pixel-static)\.spotify\.com/?["'][^>]*>\s*"#,
                in: content,
                with: ""
            ) else { return nil }
            return PatchResult(content: next)
        },
        Patch(
            id: "defer-route-prefetch",
            description: "Defer route-chunk prefetch hints until after load and idle",
            risk: .low,
            enabledByDefault: true,
            target: "xpui-snapshot.js"
        ) { content in
            let from = #"n.O(0,[7207],()=>{[2457,3142,6725,9914,1242,4694,6530,6787,4406,1389,8299,4851,846,1498,1723].map(n.E)},5);"#
            let to = #"n.O(0,[7207],()=>{var prefetch=function(){[2457,3142,6725,9914,1242,4694,6530,6787,4406,1389,8299,4851,846,1498,1723].map(n.E)};if(document.readyState==="complete"&&window.requestIdleCallback)requestIdleCallback(prefetch,{timeout:2500});else window.addEventListener("load",function(){if(window.requestIdleCallback)requestIdleCallback(prefetch,{timeout:2500});else setTimeout(prefetch,1200)},{once:true})},5);"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "disable-sentry",
            description: "Stop the bundled Sentry SDK from initializing",
            risk: .low,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let from = #"tx=(e,t,i={},r,n)=>{try{let a;"#
            let to = #"tx=(e,t,i={},r,n)=>{return;try{let a;"#
            guard content.contains("de32132fc06e4b28965ecf25332c3a25"), content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "popper-cache-scrollable",
            description: "Cache floating-ui isScrollable() per element for 1 s",
            risk: .low,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let from = #"function I(e){var t=S(e),i=t.overflow,r=t.overflowX,n=t.overflowY;return/auto|scroll|overlay|hidden/.test(i+n+r)}"#
            let to = #"function I(e){var t=Date.now(),c=e.__xsoaSc;if(c&&t-c.t<1000)return c.v;var s=S(e),i=s.overflow,r=s.overflowX,n=s.overflowY,v=/auto|scroll|overlay|hidden/.test(i+n+r);try{e.__xsoaSc={t:t,v:v}}catch(x){}return v}"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "scrollbars-debounce-raf",
            description: "Coalesce OverlayScrollbars updates into a frame while away",
            risk: .medium,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let from = #"if("number"==typeof t){let e=t?T:g,i=t?S:_;return r=>{let n=e(()=>r(),t);return()=>{i(n)}}}return t&&t._"#
            let to = #"if("number"==typeof t){return r=>{let useRaf=!document.hidden&&!document.hasFocus(),n=useRaf?g(()=>r()):T(()=>r(),document.hidden?0:t);return()=>{useRaf?_(n):S(n)}}}return t&&t._"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "react-query-away-batching",
            description: "Batch React Query mutation notifications while away",
            risk: .medium,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let from = #"let r,n,a,o,s,l,c=i(18208).Zq,u=(r=[],n=0,a=e=>{e()},o=e=>{e()},s=c,{batch:e=>{let t;n++;try{t=e()}finally{let e;--n||(e=r,r=[],e.length&&s(()=>{o(()=>{e.forEach(e=>{a(e)})})}))}return t},batchCalls:e=>(...t)=>{l(()=>{e(...t)})},schedule:l=e=>{n?r.push(e):s(()=>{a(e)})},setNotifyFunction:e=>{a=e},setBatchNotifyFunction:e=>{o=e},setScheduler:e=>{s=e}});"#
            let to = #"let r,n,a,o,s,l,c=i(18208).Zq,qp=[],qt=null,qf=()=>{let e=qp;qp=[];qt=null;e.length&&o(()=>{e.forEach(t=>{a(t)})})},qq=e=>{qp.push(...e);qt||(qt=setTimeout(qf,1e3))},u=(r=[],n=0,a=e=>{e()},o=e=>{e()},s=c,{batch:e=>{let t;n++;try{t=e()}finally{let e;--n||(e=r,r=[],e.length&&((document.hidden||!document.hasFocus())?qq(e):s(()=>{o(()=>{e.forEach(e=>{a(e)})})})))}return t},batchCalls:e=>(...t)=>{l(()=>{e(...t)})},schedule:l=e=>{n?r.push(e):s(()=>{a(e)})},setNotifyFunction:e=>{a=e},setBatchNotifyFunction:e=>{o=e},setScheduler:e=>{s=e}});if(typeof window!=="undefined"){window.addEventListener("focus",qf);document.addEventListener("visibilitychange",()=>{document.hidden||qf()})}"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "coalesce-top-layer-mutations",
            description: "Batch React Aria top-layer MutationObserver records",
            risk: .medium,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let helper = #";window.__xsoaTopLayerMO=window.__xsoaTopLayerMO||function(cb){var Native=MutationObserver,pending=[],scheduled=false;return new Native(function(records,observer){pending.push.apply(pending,records);if(scheduled)return;scheduled=true;var run=function(){scheduled=false;var batch=pending;pending=[];if(document.hidden||typeof requestAnimationFrame!=="function")setTimeout(function(){cb(batch.filter(function(r){return r.target&&r.target.isConnected}),observer)},0);else requestAnimationFrame(function(){cb(batch.filter(function(r){return r.target&&r.target.isConnected}),observer)})};run()})};"#
            var next = content
            if !next.contains("window.__xsoaTopLayerMO") { next = helper + next }
            let firstFrom = #"new MutationObserver(e=>{for(let t of e)if("childList"===t.type&&![...d,...p].some(e=>e.contains(t.target)))for(let e of t.addedNodes)(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===e.dataset.liveAnnouncer||"true"===e.dataset.reactAriaTopLayer)?d.add(e):e instanceof Element&&h(e)})"#
            let firstTo = #"new window.__xsoaTopLayerMO(e=>{for(let t of e)if("childList"===t.type&&![...d,...p].some(e=>e.contains(t.target)))for(let e of t.addedNodes)if(e.isConnected)(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===e.dataset.liveAnnouncer||"true"===e.dataset.reactAriaTopLayer)?d.add(e):e instanceof Element&&h(e)})"#
            let secondFrom = #"new MutationObserver(e=>{for(let i of e)if("childList"===i.type&&i.target.isConnected&&![...l,...c].some(e=>J(e,i.target)))for(let e of i.addedNodes){var t;(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===(t=e).dataset.liveAnnouncer||void 0!==t.dataset.reactAriaTopLayer)?l.add(e):e instanceof Element&&d(e)}})"#
            let secondTo = #"new window.__xsoaTopLayerMO(e=>{for(let i of e)if("childList"===i.type&&i.target.isConnected&&![...l,...c].some(e=>J(e,i.target)))for(let e of i.addedNodes)if(e.isConnected){var t;(e instanceof HTMLElement||e instanceof SVGElement)&&("true"===(t=e).dataset.liveAnnouncer||void 0!==t.dataset.reactAriaTopLayer)?l.add(e):e instanceof Element&&d(e)}})"#
            let hits = (next.contains(firstFrom) ? 1 : 0) + (next.contains(secondFrom) ? 1 : 0)
            if hits == 0 { return nil }
            next = next.replacingOccurrences(of: firstFrom, with: firstTo)
            next = next.replacingOccurrences(of: secondFrom, with: secondTo)
            return PatchResult(content: next)
        },
        Patch(
            id: "react-scheduler-away-gate",
            description: "Coalesce React scheduler MessagePort work into 10 Hz while away; flush immediately on focus",
            risk: .medium,
            enabledByDefault: true,
            target: "xpui-modules.js"
        ) { content in
            let from = #"var L=new MessageChannel,k=L.port2;L.port1.onmessage=P,o=function(){k.postMessage(null)}"#
            let to = #"var L=new MessageChannel,k=L.port2,awayTick=null;L.port1.onmessage=function(){if(document.hidden||!document.hasFocus()){awayTick||(awayTick=setTimeout(function(){awayTick=null;P()},100));return}P()},o=function(){k.postMessage(null)}"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: to))
        },
        Patch(
            id: "popper-skip-scale",
            description: "Skip Popper scale reads (experimental)",
            risk: .experimental,
            enabledByDefault: false,
            target: "xpui-modules.js"
        ) { content in
            let from = #"t&&(0,l.sb)(e)&&(n=e.offsetWidth>0&&d(r.width)/e.offsetWidth||1,a=e.offsetHeight>0&&d(r.height)/e.offsetHeight||1);"#
            guard content.contains(from) else { return nil }
            return PatchResult(content: content.replacingOccurrences(of: from, with: ""))
        },
        Patch(
            id: "no-animations",
            description: "Suppress UI transitions/animations (experimental)",
            risk: .experimental,
            enabledByDefault: false,
            target: "index.html"
        ) { content in
            let css = #"*,*::before,*::after{animation-duration:0.01ms!important;animation-delay:0ms!important;transition-duration:0.01ms!important;transition-delay:0ms!important;scroll-behavior:auto!important}"#
            if content.contains("xsoa.css") { return nil }
            return PatchResult(
                content: content.replacingOccurrences(
                    of: "</body>",
                    with: "<link rel='stylesheet' href='xsoa.css'></body>"
                ),
                extraFiles: ["xsoa.css": css]
            )
        },
    ]

    public static func patch(id: String) -> Patch? { all.first { $0.id == id } }
}
