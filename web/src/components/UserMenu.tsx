import { useNavigate } from "react-router-dom";
import { LogOut } from "lucide-react";
import { useAuth } from "../lib/auth";
import { cx } from "./ui";

const ROLE_LABEL: Record<string, string> = { admin: "Workspace admin", ops: "Ops", worker: "Field", client: "Client" };

/** Signed-in user + sign out. Renders nothing on magic-link pages (no session). */
export function UserMenu({ dark }: { dark?: boolean }) {
  const { me, logout } = useAuth();
  const nav = useNavigate();
  if (!me?.user) return null;
  const initials = me.user.name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  return (
    <div className="flex items-center gap-2">
      <span className={cx("grid h-7 w-7 place-items-center rounded-full text-xs font-semibold", dark ? "bg-field-3 text-field-ink" : "bg-band text-ink")} aria-hidden>
        {initials}
      </span>
      <span className="hidden leading-tight sm:block">
        <span className={cx("block text-sm font-medium", dark ? "text-field-ink" : "text-ink")}>{me.user.name}</span>
        <span className={cx("block text-xs", dark ? "text-field-ink-2" : "text-ink-2")}>
          {ROLE_LABEL[me.user.role] ?? me.user.role}
          {me.org ? ` · ${me.org.name}` : ""}
        </span>
      </span>
      <button
        title="Sign out"
        aria-label="Sign out"
        onClick={async () => (await logout(), nav("/login"))}
        className={cx("rounded-md p-1.5 transition-colors", dark ? "text-field-ink-2 hover:bg-white/10 hover:text-field-ink" : "text-ink-2 hover:bg-band hover:text-ink")}
      >
        <LogOut className="h-4 w-4" />
      </button>
    </div>
  );
}
