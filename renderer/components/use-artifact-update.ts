import { useEffect, useRef } from "react";
import { api } from "@/lib/api";
import type { Artifact } from "../../src/shared/space-files";
import { parseSpaceStreamKey, PERSONAL_STREAM_KEY } from "../../src/shared/spaces";
import { SpacePath } from "../../src/shared/page-agent";
import { isHtmlPath } from "@/lib/utils";

/** Only live, successful publications in this storage scope can replace the open file. */
export function useArtifactUpdate(path: string, spaceId: string | undefined, update: (artifact: Artifact) => void) {
  const latest = useRef(update);
  latest.current = update;
  useEffect(() => {
    const seen = new Set<string>();
    return api()?.onEvent?.((e) => {
      if (e.kind !== "dialog" || e.event.type !== "tool.finished" || e.event.outcome !== "ok") return;
      const key = e.streamKey ?? PERSONAL_STREAM_KEY;
      if (spaceId ? parseSpaceStreamKey(key)?.spaceId !== spaceId : key !== PERSONAL_STREAM_KEY) return;
      // Main validates the artifact extension even on older contract versions.
      const artifact = (e.event as { artifact?: Artifact }).artifact;
      if (!artifact) return;
      if (artifact.path !== path && !(artifact.page?.revisionOf === path && isHtmlPath(path) && isHtmlPath(artifact.path) && SpacePath.safeParse(artifact.path).success)) return;
      const eventId = key + "/" + e.event.toolCallId;
      if (seen.has(eventId)) return;
      seen.add(eventId);
      latest.current(artifact);
    });
  }, [path, spaceId]);
}
