import React, { useEffect, useState } from "react";

export type TeamLogoSize = "xs" | "sm" | "md" | "lg";

const SIZE_CLASSES: Record<TeamLogoSize, { box: string; text: string }> = {
  xs: { box: "w-5 h-5 rounded-[4px]", text: "text-[9px]" },
  sm: { box: "w-7 h-7 rounded-[6px]", text: "text-[10px]" },
  md: { box: "w-10 h-10 rounded-[8px]", text: "text-xs" },
  lg: { box: "w-14 h-14 rounded-[10px]", text: "text-sm" },
};

function computeInitials(name: string, clanTag?: string | null): string {
  const tag = (clanTag ?? "").trim().replace(/[^a-zA-Z0-9]/g, "");
  if (tag.length > 0) return tag.slice(0, 3).toUpperCase();
  const words = name
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length >= 2) {
    return `${words[0][0] ?? ""}${words[1][0] ?? ""}`.toUpperCase();
  }
  return (name.trim().replace(/[^a-zA-Z0-9]/g, "").slice(0, 2) || "TM").toUpperCase();
}

export interface TeamLogoBadgeProps {
  name: string;
  clanTag?: string | null;
  logoUrl?: string | null;
  size?: TeamLogoSize;
  className?: string;
}

export const TeamLogoBadge: React.FC<TeamLogoBadgeProps> = ({
  name,
  clanTag,
  logoUrl,
  size = "sm",
  className = "",
}) => {
  const [imgFailed, setImgFailed] = useState(false);

  useEffect(() => {
    setImgFailed(false);
  }, [logoUrl]);

  const dims = SIZE_CLASSES[size];
  const showImage = Boolean(logoUrl) && !imgFailed;

  return (
    <span
      className={`inline-flex items-center justify-center shrink-0 overflow-hidden border border-white/[0.12] bg-[#171a1f] ${dims.box} ${className}`}
      aria-hidden="true"
    >
      {showImage ? (
        <img
          src={logoUrl ?? ""}
          alt=""
          loading="lazy"
          decoding="async"
          onError={() => setImgFailed(true)}
          className="w-full h-full object-cover"
        />
      ) : (
        <span className={`font-mono font-semibold tracking-tight text-prism select-none ${dims.text}`}>
          {computeInitials(name, clanTag)}
        </span>
      )}
    </span>
  );
};
