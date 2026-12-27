import { describe, expect, test } from "bun:test";

import { usageFromHeader, usageToHeader } from "./usage";

describe("Subscription-Userinfo", (): void => {
  test("keeps only finite nonnegative recognized fields", (): void => {
    expect(
      usageFromHeader(
        "download=2; upload=1; total=3; expire=4; ignored=5; negative=-1; nan=NaN; bad=1x",
      ),
    ).toEqual({ download: 2, upload: 1, total: 3, expire: 4 });
    expect(usageFromHeader("ignored=1; total=NaN")).toBeUndefined();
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
