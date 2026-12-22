import React from "react";
import { ChevronDown, ChevronUp, ChevronsUpDown } from "lucide-react";
import { StatTooltip } from "./StatTooltip";

export type SortDir = "asc" | "desc";

export interface SortState<K extends string = string> {
  key: K;
  dir: SortDir;
}

export function toggleSort<K extends string>(
  prev: SortState<K>,
  key: K,
  defaultDir: SortDir = "desc",
): SortState<K> {
  if (prev.key === key) {
    return { key, dir: prev.dir === "desc" ? "asc" : "desc" };
  }
  return { key, dir: defaultDir };
}

export interface SortableHeaderProps<K extends string> {
  label: string;
  sortKey: K;
  sort: SortState<K>;
  onSort: (key: K) => void;
  align?: "left" | "right";
  tip?: string;
  className?: string;
}

export function SortableHeader<K extends string>({
  label,
  sortKey,
  sort,
  onSort,
  align = "right",
  tip,
  className = "",
}: SortableHeaderProps<K>) {
  const active = sort.key === sortKey;
  const ariaSort: "ascending" | "descending" | "none" = active
    ? sort.dir === "asc"
      ? "ascending"
      : "descending"
    : "none";

  return (
    <th
      aria-sort={ariaSort}
      className={`px-3 py-2.5 font-medium whitespace-nowrap select-none ${
        align === "right" ? "text-right" : "text-left"
      } ${className}`}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 text-xs font-medium transition-colors ${
          active ? "text-[#eef0f5]" : "text-[#a3a9b8] hover:text-[#eef0f5]"
        } ${align === "right" ? "flex-row-reverse" : ""}`}
      >
        {tip ? <StatTooltip label={label} tip={tip} /> : <span>{label}</span>}
        {active ? (
          sort.dir === "asc" ? (
            <ChevronUp className="w-3.5 h-3.5 text-teal-400 shrink-0" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 text-teal-400 shrink-0" />
          )
        ) : (
          <ChevronsUpDown className="w-3 h-3 text-[#7a8296] shrink-0" />
        )}
      </button>
    </th>
  );
}
