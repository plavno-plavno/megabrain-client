export const PERSONAL_STREAM_KEY = "personal";

export function spaceStreamKey(spaceId: string, threadId: string): string {
  return `space:${spaceId}:thread:${threadId}`;
}
