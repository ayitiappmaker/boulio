#!/usr/bin/env python3
"""Validate the checkout Envoy route with synthetic keys and an isolated local upstream.

Uses only the already-pinned Envoy image. No production endpoints or credentials.
"""
from __future__ import annotations

import concurrent.futures
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
TEMPLATE = ROOT / "envoy" / "envoy.template.yaml"
IMAGE = "envoyproxy/envoy:v1.39.6@sha256:1fde8efee875e4e4f6a39a90fe49d9338e1caacce5762034ef9fb4bbb9ad6aed"
CHECKOUT = "/rest/v1/rpc/commercial_create_store_order"
ANON = "synthetic-anon-key"
SERVICE = "synthetic-service-key"


def free_port() -> int:
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def docker(*args: str) -> str:
    result = subprocess.run(["docker", *args], check=True, capture_output=True, text=True)
    return result.stdout.strip()


def request(port: int, path: str = CHECKOUT, *, method: str = "POST", ip: str | None = None,
            key: str | None = ANON, spoof: bool = False) -> tuple[int, dict[str, str], bytes]:
    headers = {"content-type": "application/json"}
    if key is not None:
        headers["apikey"] = key
    if ip is not None:
        headers["x-boulio-client-ip"] = ip
    if spoof:
        headers["x-forwarded-for"] = "198.51.100.250"
        headers["cf-connecting-ip"] = "198.51.100.251"
    if method == "OPTIONS":
        headers = {"origin": "https://merchant.example", "access-control-request-method": "POST",
                   "access-control-request-headers": "apikey,content-type"}
    req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=b"{}" if method == "POST" else None,
                                 headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=5) as response:
            return response.status, dict(response.headers), response.read()
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), error.read()


def run() -> None:
    template = TEMPLATE.read_text()
    assert template.index("- name: envoy.filters.http.cors\n", template.index("http_filters:")) < template.index("- name: envoy.filters.http.lua\n", template.index("http_filters:")) < template.index("- name: envoy.filters.http.local_ratelimit\n", template.index("http_filters:"))
    assert template.index("- name: store-checkout\n") < template.index("- name: rest-v1-protected\n")
    assert "max_dynamic_descriptors: 1024" in template and "local_rate_limit_per_downstream_connection: false" in template
    gateway = docker("network", "inspect", "bridge", "--format", "{{(index .IPAM.Config 0).Gateway}}")
    port = free_port()
    name = f"bs05-envoy-probe-{port}"
    config = template.replace("${ANON_KEY}", ANON).replace("${SERVICE_ROLE_KEY}", SERVICE).replace("${BOULIO_PROXY_PEER}", gateway)
    config = config.replace("address: rest\n                      port_value: 3000", "address: 127.0.0.1\n                      port_value: 3000")
    with tempfile.TemporaryDirectory(prefix="bs05-envoy-") as temp:
        path = Path(temp) / "envoy.yaml"
        path.write_text(config)
        stub_path = Path(temp) / "stub.pl"
        stub_path.write_text(r"""use IO::Socket::INET;
my $server = IO::Socket::INET->new(LocalAddr=>'127.0.0.1',LocalPort=>3000,Proto=>'tcp',Listen=>100,ReuseAddr=>1) or die $!;
while (my $client = $server->accept()) {
  my $request = <$client> // '';
  my ($method,$path) = split / /, $request;
  my %headers;
  while (my $line = <$client>) {
    last if $line =~ /^\r?\n$/;
    my ($key,$value) = split /:\s*/, $line, 2;
    $value //= ''; $value =~ s/\r?\n$//;
    $headers{lc($key)} = $value;
  }
  my $length = int($headers{'content-length'} // 0);
  read($client,my $body,$length) if $length > 0;
  my $text = ($path // '') . '|' . ($headers{'x-boulio-client-ip'} // '-') . '|' . ($headers{'x-forwarded-for'} // '-') . '|' . ($headers{'cf-connecting-ip'} // '-');
  print $client "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: ",length($text),"\r\nConnection: close\r\n\r\n",$text;
  close $client;
}
""")
        docker("run", "--rm", "--network", "none", "-v", f"{path}:/tmp/envoy.yaml:ro", "--entrypoint", "envoy", IMAGE,
               "-c", "/tmp/envoy.yaml", "--mode", "validate")
        print("PASS pinned Envoy configuration validation")
        try:
            docker("run", "--rm", "-d", "--name", name,
                   "-p", f"127.0.0.1:{port}:8000", "-v", f"{path}:/tmp/envoy.yaml:ro", "-v", f"{stub_path}:/tmp/stub.pl:ro",
                   "--entrypoint", "bash", IMAGE, "-c", "perl /tmp/stub.pl & exec envoy -c /tmp/envoy.yaml --log-level error")
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                try:
                    if request(port, "/healthz", method="GET", key=None)[0] == 200:
                        break
                except (OSError, TimeoutError):
                    pass
                time.sleep(0.2)
            else:
                raise AssertionError("Envoy did not become ready")
            # Wait for the mock REST cluster without consuming checkout tokens.
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                status, _, _ = request(port, "/rest/v1/commercial_store_products", method="GET")
                if status == 200:
                    break
                time.sleep(0.5)
            else:
                raise AssertionError(f"mock REST cluster did not become healthy: {status}")
            status, _, body = request(port, ip="198.18.0.1")
            assert status == 200 and body.decode().split("|")[0] == "/rpc/commercial_create_store_order"
            print("PASS checkout route rewrite and upstream")
            for _ in range(12):
                status, headers, _ = request(port, key=None, ip="203.0.113.10")
                assert status == 401 and headers.get("access-control-allow-origin") == "*", (status, headers)
            print("PASS missing API key rejection before checkout quota")
            status, headers, _ = request(port, method="OPTIONS", key=None)
            assert status == 200 and headers.get("access-control-allow-origin") == "https://merchant.example", (status, headers)
            print("PASS browser CORS preflight")
            assert request(port, CHECKOUT, method="GET")[0] == 405
            print("PASS method-override bypass rejection")
            status, _, body = request(port, "/rest/v1/commercial_store_products", method="GET", ip="203.0.113.12")
            assert status == 200 and body.decode().split("|")[0] == "/commercial_store_products"
            assert request(port, "/auth/v1/token?grant_type=password", key=None)[0] == 401
            assert request(port, "/functions/v1/kontak-lottery-results", method="GET", key=None)[0] == 503
            assert request(port, "/functions/v1/create-payment", key=None)[0] == 503
            print("PASS unrelated REST, authentication, lottery and payment route behavior")
            for path_variant in ("/rest/v1/rpc/%63ommercial_create_store_order", CHECKOUT + "/",
                                 "/rest/v1/rpc/%2563ommercial_create_store_order",
                                 "/rest/v1//rpc/commercial_create_store_order",
                                 "/rest/v1/rpc/./commercial_create_store_order",
                                 "/rest/v1/rpc/%2fcommercial_create_store_order"):
                status, _, body = request(port, path_variant, ip="203.0.113.2")
                assert status in (200, 400), (path_variant, status)
                if status == 200:
                    # Envoy normalized the alias before route matching; it must
                    # still reach the canonical, limited checkout route.
                    assert body.decode().split("|")[0] == "/rpc/commercial_create_store_order"
            alias_codes = [request(port, "/rest/v1/rpc/%63ommercial_create_store_order", ip="203.0.113.3")[0] for _ in range(12)]
            assert alias_codes[10] == 429
            print("PASS alternate checkout paths are rejected or charged to the checkout quota")
            # One trusted proxy peer sends different verified client identities.
            for index in range(10):
                status, _, body = request(port, ip="203.0.113.10", spoof=True)
                assert status == 200, (index, status, body)
                upstream = body.decode().split("|")
                assert upstream[1:] == ["203.0.113.10", "-", "-"], upstream
            status, headers, _ = request(port, ip="203.0.113.10", spoof=True)
            assert status == 429 and headers.get("access-control-allow-origin") == "*", (status, headers)
            assert request(port, ip="203.0.113.11")[0] == 200
            print("PASS 10/min verified-IP quota and spoofable-header stripping")
            # A direct bridge peer is not Caddy: forged X-Boulio-Client-IP values
            # must still be charged to its one TCP identity.
            envoy_ip = docker("inspect", name, "--format", "{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}")
            perl = r'''use IO::Socket::INET;
for my $i (1..11) {
 my $s = IO::Socket::INET->new(PeerAddr=>$ARGV[0],PeerPort=>8000,Proto=>'tcp',Timeout=>3) or die $!;
 print $s "POST /rest/v1/rpc/commercial_create_store_order HTTP/1.1\r\nHost: api.test\r\napikey: synthetic-anon-key\r\nX-Boulio-Client-IP: 198.51.100.$i\r\nX-Forwarded-For: 198.51.100.$i\r\nContent-Length: 2\r\nConnection: close\r\n\r\n{}";
 my $line = <$s>; $line =~ /HTTP\/1\.1 (\d+)/ or die $line; print "$1\n"; close $s;
}'''
            direct = docker("run", "--rm", "--network", "bridge", "--entrypoint", "perl", IMAGE,
                            "-MIO::Socket::INET", "-e", perl, envoy_ip)
            codes = [int(line) for line in direct.splitlines()]
            assert codes == [200] * 10 + [429], codes
            print("PASS direct-peer forwarding-header spoof resistance")
            # Restart to get an empty aggregate bucket; concurrent connections
            # exercise Envoy workers sharing the process-wide buckets.
            docker("stop", name)
            docker("run", "--rm", "-d", "--name", name,
                   "-p", f"127.0.0.1:{port}:8000", "-v", f"{path}:/tmp/envoy.yaml:ro", "-v", f"{stub_path}:/tmp/stub.pl:ro",
                   "--entrypoint", "bash", IMAGE, "-c", "perl /tmp/stub.pl & exec envoy -c /tmp/envoy.yaml --log-level error")
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                try:
                    if request(port, "/healthz", method="GET", key=None)[0] == 200:
                        break
                except (OSError, TimeoutError):
                    pass
                time.sleep(0.2)
            else:
                raise AssertionError("restarted Envoy did not become ready")
            deadline = time.monotonic() + 20
            while time.monotonic() < deadline:
                if request(port, "/rest/v1/commercial_store_products", method="GET")[0] == 200:
                    break
                time.sleep(0.5)
            else:
                raise AssertionError("restarted mock REST cluster did not become healthy")
            with concurrent.futures.ThreadPoolExecutor(max_workers=24) as pool:
                results = list(pool.map(lambda n: request(port, ip=f"203.0.114.{n // 10 + 1}")[0], range(150)))
            assert results.count(200) == 120 and results.count(429) == 30, {code: results.count(code) for code in set(results)}
            print("PASS 120/min aggregate quota across client identities and connections")
        finally:
            subprocess.run(["docker", "stop", name], check=False, capture_output=True)


if __name__ == "__main__":
    run()
