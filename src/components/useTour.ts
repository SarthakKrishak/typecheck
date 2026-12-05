import { useEffect, useState } from "react";

export function useTour() {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let seen = true;
    try { seen = localStorage.getItem("typecraft_has_seen_tour_v1") === "1"; } catch { /* storage can be disabled */ }
    if (seen) return;
    const timer = window.setTimeout(() => setOpen(true), 600);
    return () => window.clearTimeout(timer);
  }, []);

  const close = () => {
    try { localStorage.setItem("typecraft_has_seen_tour_v1", "1"); } catch { /* storage can be disabled */ }
    setOpen(false);
  };
  const replay = () => setOpen(true);
  return { open, close, replay, setOpen };
}
