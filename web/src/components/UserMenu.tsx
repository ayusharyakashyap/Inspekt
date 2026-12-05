import { useNavigate } from "react-router-dom";
import { LogOut } from "lucide-react";
import { useAuth } from "../lib/auth";
import { cx } from "./ui";

/** Signed-in user chip + logout. Renders nothing on magic-link pages (no session). */
export function UserMenu({ dark }: { dark?: boolean }) {
  const { me, logout } = useAuth();
  const nav = useNavigate();
  if (!me?.user) return null;
  return (
    <div className={cx("flex items-center gap-2 rounded-full border px-2.5 py-1 text-[11.5px]", dark ? "border-white/15 text-slate-200" : "border-slate-200 bg-white text-slate-700")}>
      <span className="font-semibold">{me.user.name}</span>
      <span className="font-mono text-[10px] opacity-60">{me.user.role}{me.org ? ` · ${me.org.name}` : ""}</span>
      <button title="Log out" onClick={async () => (await logout(), nav("/login"))} className="opacity-60 hover:opacity-100">
        <LogOut className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}
