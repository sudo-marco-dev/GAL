import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PrismDialogProvider } from "../src/components/PrismDialog";
import { TeamLogoBadge } from "../src/components/TeamLogoBadge";
import { TeamLogoManager } from "../src/components/TeamLogoManager";

vi.mock("../src/lib/cloudApi", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/cloudApi")>("../src/lib/cloudApi");
  return {
    ...actual,
    uploadTeamLogo: vi.fn(async () => ({ logoUrl: "https://example.supabase.co/storage/v1/object/public/team-logos/t1/logo-1.webp" })),
    removeTeamLogo: vi.fn(async () => ({ ok: true, logoUrl: null })),
  };
});

vi.mock("../src/lib/teamLogo", () => ({
  prepareTeamLogoPayload: vi.fn(async (file: File) => {
    if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
      throw new Error("Please select a PNG, JPEG, or WebP image.");
    }
    return {
      mimeType: "image/webp" as const,
      dataBase64: "UklGRg==",
      previewDataUrl: "data:image/webp;base64,UklGRg==",
      sizeBytes: 4,
    };
  }),
}));

import { removeTeamLogo, uploadTeamLogo } from "../src/lib/cloudApi";

describe("TeamLogoBadge", () => {
  it("renders clanTag initials when no logoUrl is provided", () => {
    render(<TeamLogoBadge name="AE NERIOUS RV" clanTag="NER" logoUrl={null} />);
    expect(screen.getByText("NER")).toBeInTheDocument();
  });

  it("renders team image and falls back to initials on load error", () => {
    const { container } = render(
      <TeamLogoBadge
        name="RV LUMIELLE"
        clanTag="LUMI"
        logoUrl="https://cdn.example.com/lumielle.webp"
      />,
    );
    const img = container.querySelector("img");
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute("src", "https://cdn.example.com/lumielle.webp");
    fireEvent.error(img!);
    expect(screen.getByText("LUM")).toBeInTheDocument();
  });
});

describe("TeamLogoManager", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uploads a valid image and notifies parent", async () => {
    const onChanged = vi.fn();
    render(
      <PrismDialogProvider>
        <TeamLogoManager
          teamId="team-1"
          teamName="RV LUMIELLE"
          clanTag="LUMI"
          logoUrl={null}
          onChanged={onChanged}
        />
      </PrismDialogProvider>,
    );

    const fileInput = screen.getByLabelText("Upload logo for RV LUMIELLE");
    const file = new File([new Uint8Array([1, 2, 3])], "logo.png", { type: "image/png" });
    fireEvent.change(fileInput, { target: { files: [file] } });

    await waitFor(() => {
      expect(uploadTeamLogo).toHaveBeenCalledWith("team-1", {
        mimeType: "image/webp",
        dataBase64: "UklGRg==",
      });
    });
    expect(onChanged).toHaveBeenCalledWith(
      "https://example.supabase.co/storage/v1/object/public/team-logos/t1/logo-1.webp",
    );
  });

  it("shows validation error for unsupported file type", async () => {
    render(
      <PrismDialogProvider>
        <TeamLogoManager
          teamId="team-1"
          teamName="RV LUMIELLE"
          clanTag="LUMI"
          logoUrl={null}
          onChanged={vi.fn()}
        />
      </PrismDialogProvider>,
    );

    const fileInput = screen.getByLabelText("Upload logo for RV LUMIELLE");
    const svg = new File(["<svg></svg>"], "evil.svg", { type: "image/svg+xml" });
    fireEvent.change(fileInput, { target: { files: [svg] } });

    expect(await screen.findByRole("alert")).toHaveTextContent(/PNG, JPEG, or WebP/i);
    expect(uploadTeamLogo).not.toHaveBeenCalled();
  });

  it("requires PrismDialog confirmation before removing a logo", async () => {
    const onChanged = vi.fn();
    render(
      <PrismDialogProvider>
        <TeamLogoManager
          teamId="team-1"
          teamName="RV LUMIELLE"
          clanTag="LUMI"
          logoUrl="https://cdn.example.com/lumielle.webp"
          onChanged={onChanged}
        />
      </PrismDialogProvider>,
    );

    fireEvent.click(screen.getByRole("button", { name: /Remove/i }));
    const dialog = await screen.findByRole("alertdialog");
    expect(dialog).toHaveTextContent("Remove the current logo for RV LUMIELLE?");

    const buttons = screen.getAllByRole("button", { name: "Remove" });
    fireEvent.click(buttons[buttons.length - 1]);

    await waitFor(() => {
      expect(removeTeamLogo).toHaveBeenCalledWith("team-1");
    });
    expect(onChanged).toHaveBeenCalledWith(null);
  });
});
