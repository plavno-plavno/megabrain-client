import { useRef, useState } from "react";
import { Camera, LoaderCircle } from "lucide-react";
import { api } from "@/lib/api";
import { useT } from "@/lib/i18n";
import { UserAvatar } from "./user-avatar";

// Send only a centered, metadata-free thumbnail. No local path or original
// image crosses the renderer boundary.
export async function avatarThumbnail(file: File) {
  if (file.size > 8 * 1024 * 1024 || !["image/jpeg", "image/png", "image/webp"].includes(file.type)) throw Error("format");
  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const edge = Math.min(image.width, image.height);
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 160;
    const ctx = canvas.getContext("2d");
    if (!ctx || !edge) throw Error("image");
    ctx.drawImage(image, (image.width - edge) / 2, (image.height - edge) / 2, edge, edge, 0, 0, 160, 160);
    return canvas.toDataURL("image/webp", 0.9);
  } finally {
    image.close();
  }
}

export function ProfilePhoto({ email, avatarUrl, custom }: { email?: string; avatarUrl?: string | null; custom?: boolean }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function save(file: File | null) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const photo = file ? await avatarThumbnail(file) : null;
      const result = await api()?.setAvatar(photo);
      if (!result?.ok) throw Error("upload");
    } catch {
      setError(t("Не удалось сохранить фото. Попробуйте ещё раз."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2 border-b border-border pb-3" aria-busy={busy}>
      <div className="flex items-center gap-3">
        <UserAvatar name={email} email={email} avatarUrl={avatarUrl} className="size-12 text-base" />
        <div className="min-w-0">
          <p className="text-sm font-medium">{t("Фото профиля")}</p>
          <p className="truncate text-xs text-muted-foreground">{email}</p>
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <input hidden ref={input} type="file" accept="image/png,image/jpeg,image/webp" data-testid="avatar-input"
          onChange={(e) => {
            const file = e.currentTarget.files?.[0];
            e.currentTarget.value = "";
            if (file) void save(file);
          }} />
        <button type="button" className="inline-flex items-center gap-1.5 rounded-lg bg-brand/10 px-3 py-2 text-xs font-medium text-brand hover:bg-brand/20 disabled:opacity-60"
          onClick={() => input.current?.click()} disabled={busy} data-testid="avatar-upload">
          {busy ? <LoaderCircle className="size-4 animate-spin" /> : <Camera className="size-4" />}
          {t("Загрузить фото")}
        </button>
        {custom && <button type="button" className="rounded-lg px-2 py-2 text-xs text-muted-foreground hover:bg-accent" disabled={busy}
          onClick={() => void save(null)} data-testid="avatar-reset">{t("Убрать своё фото")}</button>}
      </div>
      <p className="text-xs text-muted-foreground">{t("JPG, PNG или WebP до 8 МБ")}</p>
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </div>
  );
}
