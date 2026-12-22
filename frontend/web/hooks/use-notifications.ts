"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { apiClient } from "@/services/api-client";
import { useSession } from "@/store/session-store";

export interface Notification {
  id: string;
  title: string;
  body: string;
  href?: string | null;
  read: boolean;
  createdAt: string;
}

/** Los avisos de la persona. El BFF los filtra por la sesión: nunca se manda la identidad en la consulta. */
export function useNotifications() {
  const { signerId } = useSession();
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["notifications", signerId] });
  const query = useQuery({
    queryKey: ["notifications", signerId],
    queryFn: () => apiClient.get<Notification[]>("/me/notifications"),
    refetchInterval: 60_000,
  });
  const markRead = useMutation({ mutationFn: (id: string) => apiClient.patch(`/me/notifications/${id}/read`), onSuccess: refresh });
  const markAll = useMutation({ mutationFn: () => apiClient.post("/me/notifications/read-all", {}), onSuccess: refresh });
  return { query, unread: (query.data ?? []).filter((n) => !n.read).length, markRead, markAll };
}
