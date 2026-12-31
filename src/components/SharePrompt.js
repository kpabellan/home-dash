"use client";

import { useState } from "react";
import { Check, Download, MonitorSmartphone } from "lucide-react";
import { Button } from "./ui";

// The choices for a device that isn't using the shared layout. Settings → Data
// shows the same ones.
export function ShareChoices({ sharing, onExport, toast, children }) {
  const [busy, setBusy] = useState(false);
  const replacing = sharing.status === "choose";

  const share = async () => {
    if (replacing && !window.confirm("Replace the shared layout on every device with the one on this device?")) return;
    setBusy(true);
    try {
      await sharing.share();
    } catch (e) {
      toast(e.message);
    }
    setBusy(false);
  };

  return (
    <>
      <p className="text-sm text-fg-2">
        {replacing
          ? "Your devices share a layout saved on the dashboard server, but this one still has its own. Using the shared one replaces what you see here. A saved copy doesn't include the background image."
          : "Layouts can now be saved on the dashboard server, so every device shows the same one. Do this on the device whose layout you want to keep."}
      </p>
      <div className="flex flex-wrap gap-2 mt-3">
        {replacing && (
          <Button variant="primary" onClick={sharing.join}>
            <Check size={14} /> Use the shared layout
          </Button>
        )}
        <Button variant={replacing ? "default" : "primary"} onClick={share} disabled={busy}>
          <MonitorSmartphone size={14} /> Use this one on every device
        </Button>
        {replacing && onExport && (
          <Button variant="ghost" onClick={onExport} title="Save a copy of this device's layout">
            <Download size={14} /> Save a copy first
          </Button>
        )}
        {children}
      </div>
    </>
  );
}

export default function SharePrompt({ sharing, onExport, toast, hidden }) {
  const [later, setLater] = useState(false);
  if (later || hidden || (sharing.status !== "offer" && sharing.status !== "choose")) return null;
  return (
    <div
      role="region"
      aria-label="Share this layout"
      className="fixed bottom-5 left-1/2 -translate-x-1/2 z-30 panel pop-in rounded-2xl p-4 shadow-2xl w-[calc(100vw-2rem)] max-w-lg"
    >
      <h2 className="text-sm font-semibold mb-1">
        {sharing.status === "choose" ? "Which layout should this device use?" : "Use this layout on every device?"}
      </h2>
      <ShareChoices sharing={sharing} onExport={onExport} toast={toast}>
        <Button variant="ghost" onClick={() => setLater(true)}>
          Not now
        </Button>
      </ShareChoices>
    </div>
  );
}
