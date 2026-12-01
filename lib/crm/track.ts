"use client";

import { auth } from "@/lib/firebase";

/**
 * A client's own tracked link to a property's project file or photos (client 2026-12-01), so the CRM knows when they
 * open it. Falls back to the plain link if the server can't make one, so a send never fails because of tracking.
 */
export async function trackedUrl(clientId: string, propertyId: string, kind: "pdf" | "drive", url: string): Promise<string> {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token) return url;
    // The local dev copy has no admin key: it asks the live site (which allows localhost for this route).
    const base = location.hostname === "localhost" ? "https://www.binslmahre.com" : "";
    const r = await fetch(base + "/api/track-link", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify({ clientId, propertyId, kind, url }),
    });
    if (!r.ok) return url;
    const j = (await r.json()) as { url?: string };
    return j.url || url;
  } catch {
    return url;
  }
}

/** Replaces the property's photos link inside a ready message with the client's tracked one. */
export async function trackMessage(text: string, clientId: string, propertyId: string, driveLink?: string | null): Promise<string> {
  if (!driveLink || !text.includes(driveLink)) return text;
  return text.split(driveLink).join(await trackedUrl(clientId, propertyId, "drive", driveLink));
}
