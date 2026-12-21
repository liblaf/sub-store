import { Command } from "@commander-js/extra-typings";

import { loadProfile } from "@/lib/core/load-profile";
import { PROFILE_TARGET_SCHEMA } from "@/lib/core/profile";
import { writePrivateArtifact } from "@/lib/core/write-private-artifact";
import { describeError, withContext } from "@/lib/diagnostics";
import { buildProfile } from "@/lib/formats/build";

export const build: Command = new Command("build").description(
  "Build subscription artifacts",
);

for (const target of PROFILE_TARGET_SCHEMA.options) {
  const command = new Command(target)
    .argument("<profile>", "native YAML profile")
    .option(
      "-o, --output <file>",
      "output artifact",
      `artifacts/${target}.yaml`,
    )
    .action(async (file: string, options): Promise<void> => {
      try {
        const artifact = await buildProfile(await loadProfile(file), target);
        await withContext("Failed to write the output or its metadata.", () =>
          writePrivateArtifact(options.output, artifact),
        );
      } catch (error) {
        command.error(
          `Failed to build ${target} configuration. ${describeError(error)}`,
        );
      }
    });
  build.addCommand(command);
}
