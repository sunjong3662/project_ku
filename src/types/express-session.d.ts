import "express-session";

declare module "express-session" {
    interface SessionData {
        discordState?: string;
        discordStateCreatedAt?: number;
        userId?: string;
        csrfToken?: string;

        githubOAuth?: {
            userId: string;
            state: string;
            verifier?: string;
            createdAt: number;
        };
        githubAccessToken?: string;
        githubHasRepoScope?: boolean;
    }
}
