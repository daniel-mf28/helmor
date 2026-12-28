import { ChevronRight } from "lucide-react";
import { type ReactNode, useState } from "react";
import { cn } from "@/lib/utils";

export function StatsSection({
	section,
	title,
	aside,
	bar,
	children,
}: {
	section: "storage" | "plans";
	title: string;
	aside?: ReactNode;
	bar?: ReactNode;
	children: ReactNode;
}) {
	const key = `helmor.sidebar.${section}.collapsed`;
	const [collapsed, setCollapsed] = useState(() => {
		try {
			return localStorage.getItem(key) === "true";
		} catch {
			return false;
		}
	});
	function toggle() {
		setCollapsed(!collapsed);
		try {
			localStorage.setItem(key, String(!collapsed));
		} catch {
			/* Storage may be disabled. */
		}
	}
	return (
		<section className="border-t border-border/60 px-3.5 pb-2 pt-1">
			<button
				type="button"
				aria-label={title}
				aria-expanded={!collapsed}
				onClick={toggle}
				className="flex w-full cursor-pointer items-center gap-1 py-1.5 text-mini font-semibold uppercase tracking-[0.07em] text-muted-foreground hover:text-foreground"
			>
				<ChevronRight
					className={cn(
						"size-3 shrink-0 transition-transform motion-reduce:transition-none",
						!collapsed && "rotate-90",
					)}
				/>
				<span className="truncate">{title}</span>
				{aside && (!collapsed || section === "storage") && (
					<span className="ml-auto shrink-0 font-normal normal-case tracking-normal text-muted-foreground/70">
						{aside}
					</span>
				)}
			</button>
			{bar}
			{!collapsed && <div className={bar ? "mt-2" : undefined}>{children}</div>}
		</section>
	);
}

/** Keep the theme accent in low-plan bars while prioritizing status colors. */
export function ThinBar({
	fraction,
	tone = "default",
}: {
	fraction: number;
	tone?: "default" | "warning" | "danger";
}) {
	const width = `${Math.min(100, Math.max(0, fraction * 100))}%`;
	return (
		<div className="h-[3px] w-full overflow-hidden rounded-full bg-foreground/10">
			<div
				className={cn(
					"h-full rounded-full transition-[width]",
					tone === "danger"
						? "bg-[color-mix(in_oklch,var(--status-danger)_90%,var(--primary))]"
						: tone === "warning"
							? "bg-[color-mix(in_oklch,var(--status-warning)_90%,var(--primary))]"
							: "bg-primary",
				)}
				style={{ width }}
			/>
		</div>
	);
}

export function StatLine({ label, value }: { label: string; value: string }) {
	return (
		<div className="flex items-baseline text-small leading-[1.55] text-muted-foreground">
			<span className="truncate">{label}</span>
			<span className="ml-auto shrink-0 pl-2 tabular-nums text-foreground">
				{value}
			</span>
		</div>
	);
}
