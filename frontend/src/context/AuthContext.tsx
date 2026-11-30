import {
    createContext,
    useCallback,
    useContext,
    useEffect,
    useState,
} from "react";
import api, { setToken, getToken, isTransient } from "@/lib/api";
import { unsubscribePush, resyncPushSubscription } from "@/lib/push";

interface AuthUser {
    username: string;
    role: "admin" | "manager" | "viewer" | "scoring_only";
    display_name: string;
    department: string | null;
    cohort_id: number | null;
    cohort_number: number | null;
    cohort_name: string | null;
    cohort_slogan: string | null;
    is_superadmin: boolean;
}

interface TotpPending {
    token: string;
}

interface CohortChoice {
    id: number;
    name: string;
}

interface LoginResult {
    needsTotp: boolean;
    cohortChoices: CohortChoice[] | null; // 있으면 같은 아이디가 여러 기수에 존재 — 기수 선택 후 재로그인 필요
}

interface AuthContextValue {
    user: AuthUser | null;
    isLoading: boolean;
    /** 처음 내 정보를 못 받아 다시 묻는 중 (서버가 느리거나 연결이 끊김) */
    unstable: boolean;
    totpPending: TotpPending | null;
    login: (username: string, password: string, remember?: boolean, cohortId?: number) => Promise<LoginResult>;
    verifyTotp: (code: string) => Promise<void>;
    cancelTotp: () => void;
    logout: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const [user, setUser] = useState<AuthUser | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [unstable, setUnstable] = useState(false);
    const [totpPending, setTotpPending] = useState<TotpPending | null>(null);

    useEffect(() => {
        const savedToken = getToken();
        if (!savedToken) {
            setIsLoading(false);
            return;
        }
        let stop = false, wait = 2000;
        const load = () => api.get<AuthUser>("/members/me")
            .then(({ data }) => {
                setUser(data);
                setIsLoading(false);
                // 앱 열 때 자동 재구독 — 권한 허용 상태면 끊긴/갱신된 구독 자가복구
                void resyncPushSubscription(api, { subscribePath: "/notifications/ops/subscribe" });
            })
            .catch((err) => {
                if (stop) return;
                // 느리거나 끊긴 것(타임아웃·네트워크·5xx·429)은 로그아웃이 아니다 — 로그인 화면으로 보내지 않고 다시 묻는다
                if (isTransient(err)) {
                    setUnstable(true);
                    setTimeout(load, wait);
                    wait = Math.min(wait * 2, 30_000);
                    return;
                }
                if (err?.response?.status === 401) setToken(null);
                setIsLoading(false);
            });
        void load();
        return () => { stop = true; };
    }, []);

    const login = useCallback(async (username: string, password: string, remember?: boolean, cohortId?: number): Promise<LoginResult> => {
        const { data } = await api.post<{
            access_token: string | null;
            requires_totp: boolean;
            totp_pending_token: string | null;
            requires_cohort: boolean;
            cohort_choices: CohortChoice[] | null;
        }>("/auth/login", { username, password, remember: !!remember, cohort_id: cohortId ?? null });

        if (data.requires_cohort) {
            return { needsTotp: false, cohortChoices: data.cohort_choices ?? [] };
        }

        if (data.requires_totp && data.totp_pending_token) {
            // remember 값을 미리 저장해두어 TOTP 완료 후 사용
            if (remember !== undefined) {
                localStorage.setItem("ops_remember", remember ? "1" : "0");
            }
            setTotpPending({ token: data.totp_pending_token });
            return { needsTotp: true, cohortChoices: null };
        }

        if (data.access_token) {
            setToken(data.access_token, remember);
            const { data: me } = await api.get<AuthUser>("/members/me");
            setUser(me);
        }
        return { needsTotp: false, cohortChoices: null };
    }, []);

    const verifyTotp = useCallback(async (code: string) => {
        if (!totpPending) throw new Error("No TOTP pending");

        const remember = localStorage.getItem("ops_remember") === "1";
        const { data } = await api.post<{
            access_token: string | null;
        }>("/auth/verify-totp", { token: totpPending.token, totp_code: code, remember });

        if (data.access_token) {
            setTotpPending(null);
            setToken(data.access_token, remember);
            const { data: me } = await api.get<AuthUser>("/members/me");
            setUser(me);
        }
    }, [totpPending]);

    const cancelTotp = useCallback(() => {
        setTotpPending(null);
    }, []);

    const logout = useCallback(async () => {
        // 같은 기기 공용 사용 대비 — 토큰 비우기 전에 푸시 구독 정리(인증 필요).
        await unsubscribePush(api, { subscribePath: "/notifications/ops/subscribe" });
        try { await api.delete("/auth/logout"); } catch { /* ignore */ }
        // 운영진이 설문에 쓰던 답(survey_draft:u{아이디}:*)과 질문 복사함(survey_clipboard*)도 지운다
        try {
            Object.keys(localStorage).filter((k) => k.startsWith("survey_draft:u") || k.startsWith("survey_clipboard"))
                .forEach((k) => localStorage.removeItem(k));
        } catch { /* 저장소 막힘 */ }
        setToken(null);
        setUser(null);
        window.location.href = "/login";
    }, []);

    return (
        <AuthContext.Provider value={{ user, isLoading, unstable, totpPending, login, verifyTotp, cancelTotp, logout }}>
            {children}
        </AuthContext.Provider>
    );
}

export function useAuth() {
    const ctx = useContext(AuthContext);
    if (!ctx) throw new Error("useAuth must be used within AuthProvider");
    return ctx;
}
