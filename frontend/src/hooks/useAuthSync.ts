import { useEffect } from "react";
import { useSafeAuth } from "./useSafeAuth";
import { API_BASE, apiFetch, forgetSessionId, peekSessionId } from "../config";
import { dropSavedForOthers } from "../homeView";

export function useAuthSync() {
  const { userId, isLoaded } = useSafeAuth();

  useEffect(() => {
    if (!isLoaded) return;
    dropSavedForOthers(userId);
    if (!userId) return;

    const oldSessionId = peekSessionId();
    if (oldSessionId && oldSessionId !== userId) {
      apiFetch(
        `${API_BASE}/project/transfer`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ source_id: oldSessionId, target_id: userId }),
        },
        userId,
      )
        .then((res) => {
          if (res.ok) {
            forgetSessionId();
          } else {
            console.error(`[useAuthSync] project transfer failed: ${res.status}`);
          }
        })
        .catch((err) => console.error("[useAuthSync] project transfer failed:", err));
    }
  }, [isLoaded, userId]);
}
