import React, { useEffect, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { CheckCircle2 } from "lucide-react";

interface ToastPayload {
  message: string;
  seq: number;
}

export const ToastWindow: React.FC = () => {
  const [message, setMessage] = useState("已复制到剪贴板");
  const [seq, setSeq] = useState(0);

  useEffect(() => {
    const win = getCurrentWindow();
    let unlisten: (() => void) | null = null;
    win
      .listen<ToastPayload>("toast-show", (event) => {
        setMessage(event.payload.message);
        setSeq(event.payload.seq);
      })
      .then((fn) => {
        unlisten = fn;
      });
    return () => {
      if (unlisten) unlisten();
    };
  }, []);

  return (
    <div className="w-screen h-screen flex items-center justify-center bg-transparent pointer-events-none select-none">
      <div
        key={seq}
        className="glass-toolbar rounded-full px-4 py-2 flex items-center gap-2 text-xs font-medium text-slate-900 dark:text-white shadow-xl"
      >
        <CheckCircle2 className="w-4 h-4 text-emerald-500 dark:text-emerald-400 shrink-0" />
        <span>{message}</span>
      </div>
    </div>
  );
};
