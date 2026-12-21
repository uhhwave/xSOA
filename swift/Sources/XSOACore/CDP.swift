import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Minimal Chrome DevTools Protocol client for the running Spotify session.
///
/// Foundation's URLSessionWebSocketTask returns "Empty reply from server"
/// against Chrome's DevTools endpoint on Windows, so the WebSocket exchange is
/// delegated to a tiny platform helper (PowerShell on Windows, a standard
/// library Python script on Linux/macOS). The CLI itself remains Swift.
public enum CDP {
    public static func evaluate(_ expression: String, port: Int = 8088, timeout: TimeInterval = 8) throws -> Any? {
        var lastError: Error?
        for attempt in 0..<5 {
            do {
                return try evaluateOnce(expression, port: port, timeout: timeout)
            } catch {
                lastError = error
                if attempt < 4 { Thread.sleep(forTimeInterval: 1.0) }
            }
        }
        throw lastError ?? NSError(domain: "xsoa", code: 15, userInfo: nil)
    }

    private static func evaluateOnce(_ expression: String, port: Int, timeout: TimeInterval) throws -> Any? {
        let payload: [String: Any] = [
            "id": 1,
            "method": "Runtime.evaluate",
            "params": [
                "expression": expression,
                "returnByValue": true,
                "awaitPromise": true,
            ],
        ]
        let payloadData = try JSONSerialization.data(withJSONObject: payload)
        let temp = URL(fileURLWithPath: NSTemporaryDirectory())
            .appendingPathComponent("xsoa-cdp-\(UUID().uuidString).json")
        try payloadData.write(to: temp)
        defer { try? FileManager.default.removeItem(at: temp) }

        let result: ProcessResult
        #if os(Windows)
        let script = windowsScript
        let scriptURL = temp.deletingLastPathComponent().appendingPathComponent("xsoa-cdp-\(UUID().uuidString).ps1")
        try script.write(to: scriptURL, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: scriptURL) }
        result = ProcessRunner.run(
            #"C:\Windows\System32\WindowsPowerShell\v1.0\powershell.exe"#,
            arguments: ["-NoProfile", "-File", scriptURL.path, String(port), temp.path]
        )
        #else
        let script = pythonScript
        let scriptURL = temp.deletingLastPathComponent().appendingPathComponent("xsoa-cdp-\(UUID().uuidString).py")
        try script.write(to: scriptURL, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: scriptURL) }
        let python = FileManager.default.fileExists(atPath: "/usr/bin/python3") ? "/usr/bin/python3" : "/usr/local/bin/python3"
        result = ProcessRunner.run(python, arguments: [scriptURL.path, String(port), temp.path])
        #endif

        if result.code != 0 || result.stdout.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            throw NSError(
                domain: "xsoa",
                code: 9,
                userInfo: [NSLocalizedDescriptionKey: "Spotify is not reachable over CDP: \(result.stderr.trimmingCharacters(in: .whitespacesAndNewlines))"]
            )
        }
        guard let data = result.stdout.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              object["id"] as? Int == 1 else {
            throw NSError(domain: "xsoa", code: 10, userInfo: [NSLocalizedDescriptionKey: "Unexpected CDP reply"])
        }
        return ((object["result"] as? [String: Any])?["result"] as? [String: Any])?["value"]
    }

    private static let windowsScript = """
$ErrorActionPreference = 'Stop'
$port = [int]$args[0]
$payload = [IO.File]::ReadAllText($args[1])
$targets = Invoke-RestMethod "http://127.0.0.1:$port/json/list"
$target = $targets | Where-Object { $_.type -eq 'page' -and ($_.url -match 'spotify|xpui') } | Select-Object -First 1
if (-not $target) { throw 'no spotify page target' }
$ws = [Net.WebSockets.ClientWebSocket]::new()
$cts = [Threading.CancellationTokenSource]::new(8000)
try {
  $null = $ws.ConnectAsync([Uri]$target.webSocketDebuggerUrl, $cts.Token).GetAwaiter().GetResult()
  $bytes = [Text.Encoding]::UTF8.GetBytes($payload)
  $null = $ws.SendAsync([ArraySegment[byte]]::new($bytes), [Net.WebSockets.WebSocketMessageType]::Text, $true, $cts.Token).GetAwaiter().GetResult()
  $buffer = New-Object byte[] 1048576
  for ($i = 0; $i -lt 20; $i++) {
    $sb = [Text.StringBuilder]::new()
    do {
      $r = $ws.ReceiveAsync([ArraySegment[byte]]::new($buffer), $cts.Token).GetAwaiter().GetResult()
      [void]$sb.Append([Text.Encoding]::UTF8.GetString($buffer, 0, $r.Count))
    } while (-not $r.EndOfMessage)
    $text = $sb.ToString()
    try { $obj = $text | ConvertFrom-Json } catch { continue }
    if ($obj.id -eq 1) { [Console]::Out.Write($text); break }
  }
}
finally {
  $ws.Dispose()
  $cts.Dispose()
}
"""

    private static let pythonScript = """
import base64, json, os, socket, struct, sys, urllib.request
port = int(sys.argv[1])
payload = open(sys.argv[2], 'rb').read()
targets = json.loads(urllib.request.urlopen('http://127.0.0.1:%d/json/list' % port, timeout=5).read())
target = next((t for t in targets if t.get('type') == 'page' and ('spotify' in t.get('url','') or 'xpui' in t.get('url',''))), None)
if not target:
    raise SystemExit('no spotify page target')
url = target['webSocketDebuggerUrl']
path = url.split('127.0.0.1:%d' % port, 1)[1]
key = base64.b64encode(os.urandom(16)).decode()
s = socket.create_connection(('127.0.0.1', port), timeout=5)
req = ('GET %s HTTP/1.1\\r\\nHost: 127.0.0.1:%d\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\nSec-WebSocket-Key: %s\\r\\nSec-WebSocket-Version: 13\\r\\n\\r\\n' % (path, port, key))
s.sendall(req.encode())
head = b''
while b'\\r\\n\\r\\n' not in head:
    head += s.recv(4096)
mask = os.urandom(4)
n = len(payload)
if n < 126:
    hdr = bytes([0x81, 0x80 | n])
elif n < 65536:
    hdr = bytes([0x81, 0x80 | 126]) + struct.pack('!H', n)
else:
    hdr = bytes([0x81, 0x80 | 127]) + struct.pack('!Q', n)
s.sendall(hdr + mask + bytes(b ^ mask[i % 4] for i, b in enumerate(payload)))

def recv_exact(n):
    out = b''
    while len(out) < n:
        chunk = s.recv(n - len(out))
        if not chunk:
            raise SystemExit('closed')
        out += chunk
    return out

for _ in range(20):
    b0, b1 = recv_exact(2)
    length = b1 & 0x7f
    if length == 126:
        length = struct.unpack('!H', recv_exact(2))[0]
    elif length == 127:
        length = struct.unpack('!Q', recv_exact(8))[0]
    masked = bool(b1 & 0x80)
    m = recv_exact(4) if masked else b''
    data = recv_exact(length)
    if masked:
        data = bytes(b ^ m[i % 4] for i, b in enumerate(data))
    if b0 & 0x0f != 1:
        continue
    text = data.decode('utf-8', 'replace')
    try:
        obj = json.loads(text)
    except Exception:
        continue
    if obj.get('id') == 1:
        sys.stdout.write(text)
        break
s.close()
"""
}
