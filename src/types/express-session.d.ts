import "express-session";

declare module "express-session" {
    interface SessionData {
        discordState?: string;
        discordStateCreatedAt?: number;
        userId?: string;
        csrfToken?: string;
    }
}
