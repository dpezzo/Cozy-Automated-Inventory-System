import { describe, it, expect } from "vitest";
import { createGeoLookup, extractFromTar, isPrivateIp } from "./geo";

function tarOf(files: { name: string; data: Buffer }[]): Buffer {
  const parts: Buffer[] = [];
  for (const f of files) {
    const h = Buffer.alloc(512);
    h.write(f.name, 0, "utf8");
    h.write(f.data.length.toString(8).padStart(11, "0") + "\0", 124, "utf8");
    parts.push(h, f.data, Buffer.alloc((512 - (f.data.length % 512)) % 512));
  }
  parts.push(Buffer.alloc(1024));
  return Buffer.concat(parts);
}

describe("chat location lookup", () => {
  it("does not save or look up private, loopback or malformed addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.9", "172.20.1.1", "::1", "fe80::1", "::ffff:10.0.0.1"]) expect(isPrivateIp(ip)).toBe(true);
    for (const ip of ["8.8.8.8", "172.32.0.1", "2001:4860:4860::8888"]) expect(isPrivateIp(ip)).toBe(false);
  });

  it("returns nothing, and does not fail, when no MaxMind account is set up", () => {
    const geo = createGeoLookup({ GEOIP_DIR: "C:/does/not/exist" } as NodeJS.ProcessEnv);
    expect(geo.lookup("8.8.8.8")).toBeNull();
    expect(geo.lookup(undefined)).toBeNull();
    expect(geo.lookup("not an ip")).toBeNull();
    geo.stop();
  });

  it("pulls the city file out of MaxMind's tar download", () => {
    const wanted = Buffer.from("MMDB-bytes");
    const tar = tarOf([
      { name: "GeoLite2-City_20261223/COPYRIGHT.txt", data: Buffer.from("c") },
      { name: "GeoLite2-City_20261223/GeoLite2-City.mmdb", data: wanted },
    ]);
    expect(extractFromTar(tar, ".mmdb")?.toString()).toBe("MMDB-bytes");
    expect(extractFromTar(tarOf([{ name: "x/readme.txt", data: Buffer.from("a") }]), ".mmdb")).toBeNull();
  });
});
