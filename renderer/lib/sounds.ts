export type Cue = "message" | "notice";
const preference = (account: string, cue: Cue) => "meridian.sound.v1/" + account + "/" + cue;
const memory = new Map<string, boolean>();

export function soundEnabled(account: string, cue: Cue) {
  const key = preference(account, cue);
  if (memory.has(key)) return memory.get(key)!;
  try {
    return localStorage.getItem(key) !== "off";
  } catch {
    return true;
  }
}

export function setSoundEnabled(account: string, cue: Cue, enabled: boolean) {
  const key = preference(account, cue);
  memory.set(key, enabled);
  try {
    localStorage.setItem(key, enabled ? "on" : "off");
  } catch {
    // Keep the preference in memory for this session.
  }
}

export function playCue(cue: Cue) {
  try {
    const clip = new Audio("/media/" + cue + ".mp3");
    void clip.play()?.catch(() => {});
  } catch {
    // An absent audio device must not interrupt the chat.
  }
}

export function createSoundPlayer(account: string, play = playCue) {
  const seen = new Set<string>();
  const last = { message: -Infinity, notice: -Infinity };
  return (cue: Cue, id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    if (seen.size > 512) seen.delete(seen.values().next().value!);
    const now = performance.now();
    if (!soundEnabled(account, cue) || now - last[cue] < 3000 || now - Math.max(last.message, last.notice) < 750) return;
    last[cue] = now;
    play(cue);
  };
}
