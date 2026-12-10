# Project Rules (`megabrain-client`)

## File Preview Layout (Split View — No Popups)

- Any in-app file preview MUST open in a dedicated inline preview pane (`FilePreviewPane`) on the **right side** of the workspace occupying **60% of available width** (`w-[60%]`), shifting/keeping the chat or main content block on the **left side**.
- **Never use popups or modal overlays** (`role="dialog"`, `aria-modal`, `fixed inset-0` overlays, or separate BrowserWindow popups) for opening or previewing files.
- Closing the preview pane returns the chat/content block to full width, and both panes stay visible and usable side-by-side while a file is open.
