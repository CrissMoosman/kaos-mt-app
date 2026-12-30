import { describe, expect, it } from "vitest";
import { LAYOUT_SCRIPT, chooseLayout, isTvUserAgent } from "../lib/layout";

const TVS = {
  "LG webOS browser": "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4606.128 Safari/537.36 WebAppManager",
  "LG webOS (older)": "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/538.2 (KHTML, like Gecko) Large Screen WebAppManager Safari/538.2",
  "LG NetCast": "Mozilla/5.0 (DirectFB; Linux armv7l) AppleWebKit/534.26+ (KHTML, like Gecko) Version/5.0 Safari/534.26+ LG Browser/5.00.00(+mouse+3D+SCREEN+TUNER; LGE; 42LM6700-UE; 04.41.23; 0x00000001;); LG NetCast.TV-2012",
  "Samsung Tizen": "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.0) AppleWebKit/537.36 (KHTML, like Gecko) 76.0.3809.146/6.0 TV Safari/537.36",
  "Fire TV": "Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7233; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/70.0.3538.110 Mobile Safari/537.36",
  "Sony Bravia": "Mozilla/5.0 (Linux; Android 10; BRAVIA 4K VH2 Build/QTG3.200305.006.S292) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/96.0.4664.104 Mobile Safari/537.36",
  "Chromecast with Google TV": "Mozilla/5.0 (Linux; Android 12.0; Build/STTL.240206.002) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/114.0.0.0 Safari/537.36 CrKey/1.56.500000 DeviceType/AndroidTV",
  "Hisense VIDAA": "Mozilla/5.0 (Linux; Andr0id 9.0; VIDAA) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/79.0.3945.79 Safari/537.36",
};

const NOT_TVS = {
  iPhone: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1",
  "Android phone": "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36",
  iPad: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15",
  "Mac Chrome": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Windows Edge": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0",
  "Kindle Fire tablet": "Mozilla/5.0 (Linux; Android 11; KFTRWI) AppleWebKit/537.36 (KHTML, like Gecko) Silk/131.3.2 like Chrome/131.0.0.0 Safari/537.36",
};

/** Runs the <head> script against a fake browser and returns what it set. */
function runScript(ua: string, search: string, stored: string | null) {
  const store = new Map<string, string>(stored ? [["kaos.layout", stored]] : []);
  let layout: string | null = null;
  const env = {
    location: { search },
    navigator: { userAgent: ua },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => void store.set(k, v),
      removeItem: (k: string) => void store.delete(k),
    },
    document: { documentElement: { setAttribute: (_: string, v: string) => (layout = v) } },
  };
  new Function("location", "navigator", "localStorage", "document", LAYOUT_SCRIPT)(
    env.location,
    env.navigator,
    env.localStorage,
    env.document,
  );
  return { layout, stored: store.get("kaos.layout") ?? null };
}

describe("TV layout detection", () => {
  it.each(Object.entries(TVS))("spots %s as a TV", (_, ua) => {
    expect(isTvUserAgent(ua)).toBe(true);
    expect(runScript(ua, "", null).layout).toBe("tv");
  });

  it.each(Object.entries(NOT_TVS))("keeps %s on the phone layout", (_, ua) => {
    expect(isTvUserAgent(ua)).toBe(false);
    expect(runScript(ua, "", null).layout).toBe("phone");
  });

  it("lets ?layout= force a layout, remembers it, and ?layout=auto forgets it", () => {
    const phone = NOT_TVS["Mac Chrome"];
    const tv = TVS["LG webOS browser"];
    expect(chooseLayout(phone, "tv", null)).toBe("tv");
    expect(runScript(phone, "?layout=tv", null)).toEqual({ layout: "tv", stored: "tv" });
    expect(chooseLayout(phone, null, "tv")).toBe("tv");
    expect(runScript(phone, "", "tv").layout).toBe("tv");
    expect(chooseLayout(tv, "phone", null)).toBe("phone");
    expect(runScript(tv, "?layout=phone", null)).toEqual({ layout: "phone", stored: "phone" });
    expect(chooseLayout(phone, "auto", "tv")).toBe("phone");
    expect(runScript(phone, "?layout=auto", "tv")).toEqual({ layout: "phone", stored: null });
  });
});
