import { z } from "zod";

import { REGEX_PATTERN_SCHEMA } from "./filter";

export const ID_SCHEMA = z.union([
  z.string().regex(/^[0-9A-HJKMNP-TV-Z]{20}$/),
  z.uuid(),
]);

export const HTTP_URL_SCHEMA = z.url({ protocol: /^https?$/ });
const printable = z
  .string()
  .min(1)
  .regex(/^[^\p{Cc}]+$/u);
export const NAME_SCHEMA = printable.refine(
  (name) => !name.startsWith("$") && !name.startsWith("__"),
);
const options = {
  path: printable.refine(
    (value) =>
      !value.startsWith("/") &&
      !value.includes("\\") &&
      !value.split("/").includes("..") &&
      /\.ya?ml$/.test(value),
  ),
  headers: z
    .record(z.string(), z.union([z.string(), z.array(z.string())]))
    .optional(),
  filter: REGEX_PATTERN_SCHEMA.optional(),
  "exclude-filter": REGEX_PATTERN_SCHEMA.optional(),
  "exclude-type": z.string().optional(),
  override: z
    .strictObject({
      "additional-prefix": z.string().optional(),
      "additional-suffix": z.string().optional(),
      "skip-cert-verify": z.boolean().optional(),
      "proxy-name": z
        .array(
          z.strictObject({
            pattern: REGEX_PATTERN_SCHEMA,
            target: z.string(),
          }),
        )
        .optional(),
    })
    .optional(),
  "__sub-store": z.strictObject({
    id: ID_SCHEMA,
    "strip-common-affixes": z.boolean().optional(),
    "web-page-url": HTTP_URL_SCHEMA.optional(),
    bwcounter: HTTP_URL_SCHEMA.optional(),
  }),
};

export const PROVIDER_SCHEMA = z.discriminatedUnion("type", [
  z.strictObject({ ...options, type: z.literal("http"), url: HTTP_URL_SCHEMA }),
  z.strictObject({ ...options, type: z.literal("file") }),
]);

export const REGISTRY_SCHEMA = z.strictObject({
  "proxy-providers": z.record(NAME_SCHEMA, PROVIDER_SCHEMA),
});

export type Provider = z.infer<typeof PROVIDER_SCHEMA>;
export type Registry = z.infer<typeof REGISTRY_SCHEMA>["proxy-providers"];
export type ProviderOptions = Pick<
  Provider,
  "override" | "filter" | "exclude-filter" | "exclude-type"
> & {
  "__sub-store"?: Pick<Provider["__sub-store"], "strip-common-affixes">;
};
