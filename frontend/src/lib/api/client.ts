import axios from "axios";
import { useAuthStore } from "@/stores/authStore";
import { queryClient } from "@/lib/queryClient";
import { useProjectStore } from "@/stores/projectStore";

// Session-expiry cleanup shared by both failure paths: dropping only the
// auth state left the previous user's query cache and persisted project
// list behind for whoever signs in next on this browser.
function clearSessionState(): void {
  localStorage.removeItem("token");
  localStorage.removeItem("refreshToken");
  queryClient.clear();
  useProjectStore.getState().clearProjects();
  useAuthStore.setState({
    token: null,
    refreshToken: null,
    isAuthenticated: false,
    user: null,
  });
}

function isAuthPath(url: string): boolean {
  const path = url.split("?")[0];
  return ["/refresh", "/token", "/logout", "/register"].some(
    (p) => path === p || path.endsWith(p),
  );
}

const API_BASE_URL = import.meta.env.VITE_API_URL || "http://localhost:8000";

const api = axios.create({
  baseURL: API_BASE_URL,
  withCredentials: true,
  headers: {
    "Content-Type": "application/json",
  },
});

export async function resolveProjectSeq(
  projectId: number,
  entity: string,
  seqOrId: number,
  signal?: AbortSignal,
): Promise<number> {
  const response = await api.get<{ id: number }>(`/projects/${projectId}/lookup/${entity}/${seqOrId}`, { signal });
  return response.data.id;
}

export const seqAPI = { resolve: resolveProjectSeq };

export const getApiErrorMessage = (error: unknown, fallback: string): string => {
  if (axios.isAxiosError(error)) {
    const detail = error.response?.data?.detail;
    if (typeof detail === "string") {
      return detail;
    }
    if (Array.isArray(detail)) {
      return detail
        .map((item) => item?.msg || item?.message)
        .filter(Boolean)
        .join(", ") || fallback;
    }
    if (detail && typeof detail === "object" && typeof detail.message === "string") {
      // Structured errors (e.g. strict CI import) carry { message, summary }.
      return detail.message;
    }
    const message = error.response?.data?.message;
    if (typeof message === "string") {
      return message;
    }
  }

  return fallback;
};

// Single-flight refresh coordination + a one-shot password-change prompt.
// Kept as module-scoped state rather than monkey-patched properties on the
// axios instance.
let isRefreshing = false;
let refreshPromise: Promise<{ access_token?: string; refresh_token?: string }> | null = null;
let passwordChangeDialogShown = false;

// Re-arm the password-change prompt after the user has changed their password,
// so a later forced-change can surface the dialog again.
export function resetPasswordChangePrompt(): void {
  passwordChangeDialogShown = false;
}

api.interceptors.request.use((config) => {
  const token = useAuthStore.getState().token;
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    const requestUrl = String(originalRequest?.url || "");
    // The public report endpoint also uses 401 for a signed-in user who is
    // outside the report's audience. Refreshing cannot grant report access.
    if (error.response?.status === 401 && requestUrl.startsWith("/analytics/shareable-reports/shared/")) {
      return Promise.reject(error);
    }
    const isAuthEndpoint = isAuthPath(requestUrl);

    if (error.response?.status === 403 &&
        error.response?.data?.detail?.includes("Password change required")) {
      if (!passwordChangeDialogShown) {
        passwordChangeDialogShown = true;
        window.dispatchEvent(new CustomEvent('passwordChangeRequired'));
      }
      return Promise.reject(error);
    }

    // Read-only (viewer) guard from the backend. Surface a friendly toast so any
    // write control that wasn't gated in the UI still fails gracefully instead of
    // looking broken. The backend remains the source of truth.
    if (error.response?.status === 403 &&
        error.response?.data?.detail === "Viewer role is read-only") {
      window.dispatchEvent(new CustomEvent('viewerReadOnly'));
      return Promise.reject(error);
    }

    if (error.response?.status === 401 && !originalRequest._retry && !isAuthEndpoint) {
      if (isRefreshing && refreshPromise) {
        try {
          await refreshPromise;
          const token = useAuthStore.getState().token;
          if (token) {
            originalRequest.headers.Authorization = `Bearer ${token}`;
          }
          originalRequest._retry = true;
          return api(originalRequest);
        } catch (refreshError) {
          return Promise.reject(refreshError);
        }
      }

      originalRequest._retry = true;

      try {
        isRefreshing = true;
        const refreshToken = useAuthStore.getState().refreshToken;
        refreshPromise = api.post("/refresh", refreshToken ? {
          refresh_token: refreshToken,
        } : {}).then((response) => response.data);
        const response = await refreshPromise;

        useAuthStore.setState({
          token: response.access_token,
          refreshToken: response.refresh_token || refreshToken || null,
        });

        if (response.access_token) {
          originalRequest.headers.Authorization = `Bearer ${response.access_token}`;
        }
        return api(originalRequest);
      } catch (refreshError) {
        if (!axios.isAxiosError(refreshError) || refreshError.response?.status !== 401) {
          console.error("Token refresh failed:", refreshError);
        }
        clearSessionState();

        if (window.location.pathname !== "/login") {
          const next = encodeURIComponent(window.location.pathname + window.location.search);
          window.location.href = `/login?next=${next}`;
        }
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
        refreshPromise = null;
      }
    }

    if (error.response?.status === 401 && isAuthEndpoint) {
      clearSessionState();
      if (window.location.pathname !== "/login") {
        const next = encodeURIComponent(window.location.pathname + window.location.search);
        window.location.href = `/login?next=${next}`;
      }
    }

    return Promise.reject(error);
  }
);

export { api };
