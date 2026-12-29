import { networkInterfaces } from "node:os";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import http from "node:http";
import test from "node:test";
import { readFileSync } from "node:fs";
import { createStormtraceServer, normalizeHistoryFlashes } from "../server.js";

function request(port, path, headers = {}) {
  return new Promise((resolve, reject) => {
    const call = http.request({ host: "127.0.0.1", port, path, headers }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk) => { body += chunk; });
      response.on("end", () => resolve({ status: response.statusCode, headers: response.headers, body }));
    });
    call.on("error", reject);
    call.end();
  });
}

test("server rejects malformed and non-file paths without terminating", async (context) => {
  const server = createStormtraceServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();

  const malformed = await request(port, "/%ZZ");
  assert.equal(malformed.status, 400);
  assert.deepEqual(JSON.parse(malformed.body), { error: "Invalid request path" });

  for (const path of ["/.env", "/%2eenv", "/.git/config", "/providers/../.env"]) assert.equal((await request(port, path)).status, 404);

  const directory = await request(port, "/vendor/");
  assert.equal(directory.status, 404);

  const health = await request(port, "/api/health");
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.body).ok, true);

  const home = await request(port, "/");
  assert.equal(home.status, 200);
  assert.doesNotMatch(home.headers["content-security-policy"], /unpkg/);
});

test("the optional lightning key is never sent along with a redirect", async () => {
  let asked; const provider = new globalThis.StormtraceCore.LightningHistoryProvider({ apiKey: "secret", fetch: async (_url, options) => { asked = options; return { ok: true, json: async () => ({ flashes: [] }) }; } });
  await provider.history(); assert.equal(asked.redirect, "error");
  const output = execFileSync("python3", ["-c", `
import http.server, threading
from urllib.request import Request
from providers.lightning_history import LightningHistoryProvider, ProviderError
from providers import lightning_history as H
seen = []
class Other(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        seen.append((self.path, self.headers.get("X-API-Key")))
        if self.path == "/away": self.send_response(200); self.end_headers(); self.wfile.write(b'{"flashes":[]}'); return
        self.send_response(302); self.send_header("Location", "http://localhost:%d/away" % self.server.server_port); self.end_headers()
    def log_message(self, *a): pass
http = http.server.HTTPServer(("127.0.0.1", 0), Other); threading.Thread(target=http.serve_forever, daemon=True).start()
H.Request = lambda url, headers: Request("http://127.0.0.1:%d/first" % http.server_port, headers=headers)
try: LightningHistoryProvider("secret", log=lambda e: None).history(); raise AssertionError("followed")
except ProviderError as error: assert error.code == "upstream", error.code
assert seen == [("/first", "secret")], seen
print("ok")`], { encoding: "utf8" });
  assert.equal(output.trim(), "ok");
});

test("Node and Python fallback servers normalize history identically", () => {
  const input = [
    { flash_id: "valid", flash_timestamp_utc: "2026-10-01T12:30:00", lat: "51.5", lon: "-0.12" },
    { flash_id: "offset", flash_timestamp_utc: "2026-10-01T14:30:00+02:00", lat: 1, lon: 2 },
    { flash_id: "bad-time", flash_timestamp_utc: "never", lat: 0, lon: 0 },
    { flash_id: "bad-lat", flash_timestamp_utc: "2026-10-01T12:30:00Z", lat: 91, lon: 0 },
    { flash_id: "missing-lat", flash_timestamp_utc: "2026-10-01T12:30:00Z", lat: null, lon: 0 },
    { flash_timestamp_utc: "2026-10-01T12:30:00Z", lat: 0, lon: 0 },
  ];
  const python = execFileSync("python3", ["-c", [
    "import json, server, sys",
    "print(json.dumps(server.normalize_history_flashes(json.loads(sys.stdin.read())), separators=(',', ':')))"
  ].join("; ")], { input: JSON.stringify(input), encoding: "utf8" });
  assert.deepEqual(normalizeHistoryFlashes(input), JSON.parse(python));
});

test("manifest is the only hard-coded application version", () => {
  const version = JSON.parse(readFileSync(new URL("../manifest.json", import.meta.url), "utf8")).version;
  assert.match(version, /^\d+\.\d+\.\d+$/);
  for (const file of ["index.html", "package.json", "server.js", "server.py", "start-app.sh"]) {
    const source = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
    assert.equal(source.includes(version), false, `${file} duplicates ${version}`);
  }
});


test("warnings endpoint keeps optional setup and typed failures distinct from empty success", async (context) => {
  const provider = { apiKey: "", health: { available: false }, current: async () => ({ records: [], observations: [], health: { available: true } }) };
  const server = createStormtraceServer({ warningsProvider: provider });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address();
  const missing = JSON.parse((await request(port, "/api/warnings")).body); assert.equal(missing.configured, false); assert.equal(missing.health.freshness, "unavailable");
  provider.apiKey = "test-secret"; const empty = JSON.parse((await request(port, "/api/warnings")).body); assert.equal(empty.configured, true); assert.deepEqual(empty.records, []); assert.doesNotMatch(JSON.stringify(empty), /test-secret/);
  provider.current = async () => { throw new Error("test-secret"); };
  const failed = await request(port, "/api/warnings"); assert.equal(failed.status, 502); assert.equal(JSON.parse(failed.body).providerError.code, "network"); assert.doesNotMatch(failed.body, /test-secret/);
});

test("Python fallback exposes warnings setup, normalized success, errors and hidden-file denial", () => {
  const output = execFileSync("python3", ["-c", `
import json,threading,urllib.request,urllib.error,server
from providers.metoffice_warnings import WarningError
class Stub:
    api_key=''
    health={'available':False}
    mode='success'
    def current(self):
        if self.mode=='failure': raise WarningError('authentication',401)
        return {'records':[], 'observations':[], 'health':{'available':True}}
server.WARNINGS_PROVIDER=Stub()
http=server.ThreadingHTTPServer(('127.0.0.1',0),server.Handler)
t=threading.Thread(target=http.serve_forever,daemon=True); t.start()
def get(path):
    try:
        with urllib.request.urlopen('http://127.0.0.1:'+str(http.server_port)+path) as r: return r.status,json.load(r)
    except urllib.error.HTTPError as e: return e.code,json.load(e)
assert get('/api/warnings')[1]['configured'] is False
server.WARNINGS_PROVIDER.api_key='test-secret'
assert get('/api/warnings')[1]['records']==[]
server.WARNINGS_PROVIDER.mode='failure'
status,body=get('/api/warnings'); assert status==502 and body['providerError']['code']=='authentication'
assert 'test-secret' not in json.dumps(body)
for path in ['/.env','/%2eenv','/.git/config']:
    assert get(path)[0]==404
for path in ['/docs/','/core/','/tests/','/%00','/docs/%00']: assert get(path)[0]==404, path
for path in ['/.env','/%2eenv','/.git/config']:
    try: urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:'+str(http.server_port)+path,method='HEAD')); raise AssertionError('HEAD exposed hidden file')
    except urllib.error.HTTPError as e: assert e.code==404
http.shutdown(); http.server_close(); print('ok')
`], { encoding: 'utf8' }); assert.equal(output.trim(), 'ok');
});

test('radar HTTP routes serve normalized frames and PNG resources and sanitize failures', async (context) => {
  const provider = { health: {}, frames: async () => ({ records: [], missingDependencies: [] }), image: async (key) => { if (key !== 'test-frame') throw new Error('private details'); return Buffer.from([137,80,78,71]); } };
  const server = createStormtraceServer({ radarProvider: provider }); await new Promise((resolve) => server.listen(0,'127.0.0.1',resolve));
  context.after(() => new Promise((resolve) => server.close(resolve))); const { port } = server.address();
  const metadata=await request(port,'/api/radar');assert.equal(metadata.status,200);assert.deepEqual(JSON.parse(metadata.body).records,[]);
  const image=await request(port,'/api/radar/frame?key=test-frame');assert.equal(image.status,200);assert.equal(image.headers['content-type'],'image/png');
  const error=await request(port,'/api/radar/frame?key=arbitrary');assert.equal(error.status,502);assert.doesNotMatch(error.body,/private details/);
});

test("both servers answer only to this computer's own names, and allow the same outside addresses", async (context) => {
  const server = createStormtraceServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  context.after(() => new Promise((resolve) => server.close(resolve)));
  const { port } = server.address(), hosts = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`, `evil.example:${port}`, "127.0.0.1.evil.example"];
  const node = [];
  for (const host of hosts) node.push((await request(port, "/api/health", { host })).status);
  assert.deepEqual(node, [200, 200, 200, 403, 403]);
  // An address with a host of its own must not stand in for the Host header, and is no address of this server.
  for (const path of ["//127.0.0.1/api/health", "/\\127.0.0.1/api/health", "//localhost/api/watch", "http://127.0.0.1/api/health"]) {
    assert.equal((await request(port, path, { host: "evil.example" })).status, 403, `${path} from a strange name`);
    assert.equal((await request(port, path, { host: hosts[0] })).status, 400, `${path} from this computer`);
  }
  for (const host of ["evil.example@127.0.0.1", "127.0.0.1/evil.example", "evil.example#127.0.0.1"]) assert.equal((await request(port, "/api/health", { host })).status, 403, host);
  const home = await request(port, "/"), policy = home.headers["content-security-policy"];
  assert.match(policy, /https:\/\/noaa-goes19\.s3\.amazonaws\.com/); assert.match(policy, /https:\/\/view\.eumetsat\.int/); assert.doesNotMatch(policy, /wss:/);

  const python = JSON.parse(execFileSync("python3", ["-c", `
import http.client, json, sys, threading
from http.server import ThreadingHTTPServer
import server
server.Handler.log_message = lambda *args: None
http_server = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
threading.Thread(target=http_server.serve_forever, daemon=True).start()
port = http_server.server_address[1]
def ask(path, host, method="GET"):
    connection = http.client.HTTPConnection("127.0.0.1", port, timeout=5)
    connection.request(method, path, headers={"Host": host})
    response = connection.getresponse(); body = response.read()
    return response.status, response.getheader("Content-Security-Policy"), body.decode()
hosts = [f"127.0.0.1:{port}", f"localhost:{port}", f"[::1]:{port}", f"evil.example:{port}", "127.0.0.1.evil.example"]
print(json.dumps({"get": [ask("/api/health", host)[0] for host in hosts], "head": ask("/", "evil.example", "HEAD")[0], "post": ask("/api/bar-status", "evil.example", "POST")[0], "policy": ask("/", hosts[0])[1]}))
`], { encoding: "utf8" }));
  assert.deepEqual(python.get, node); assert.equal(python.head, 403); assert.equal(python.post, 403);
  assert.equal(python.policy, policy);
});

test("the Python server starts on an IPv6 loopback address too", { skip: !Object.values(networkInterfaces()).flat().some((item) => item.address === "::1") }, () => {
  const output = execFileSync("python3", ["-c", `
import server, threading, urllib.request
http = server.Server(("::1", 0), server.Handler); server.PORT = http.server_port
threading.Thread(target=http.serve_forever, daemon=True).start()
print(urllib.request.urlopen("http://[::1]:%d/api/health" % http.server_port).status); http.shutdown()`], { encoding: "utf8", env: { ...process.env, STORMTRACE_HOST: "::1" }, stdio: ["ignore", "pipe", "ignore"] });
  assert.equal(output.trim(), "200");
});
