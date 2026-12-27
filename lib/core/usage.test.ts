import { describe, expect, test } from "bun:test";

import { usageToHeader } from "./usage";

describe("Subscription-Userinfo", (): void => {
  test("passes an opaque upstream field through unchanged", () => {
    const header = "total=9007199254740993; quota=extra; upload=0001";
    expect(usageToHeader(header)).toBe(header);
  });

  test("serializes headers in protocol order and maps bwcounter usage without expiry", (): void => {
    expect(usageToHeader({ total: 3, upload: 1, expire: 4 })).toBe(
      "upload=1; total=3; expire=4",
    );
    expect(usageToHeader({ download: 1, total: 3 })).toBe(
      "download=1; total=3",
    );
  });
});
