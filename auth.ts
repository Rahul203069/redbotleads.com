import NextAuth, { type NextAuthOptions, type Profile } from "next-auth";
import CredentialsProvider from "next-auth/providers/credentials";
import GoogleProvider from "next-auth/providers/google";
import { PrismaAdapter } from "@next-auth/prisma-adapter";
import { lookup as dnsLookup } from "node:dns";
import type { LookupFunction } from "node:net";

import { normalizeEmail } from "@/lib/auth-input";
import { SHOPHUNTER_ADMIN_EMAIL } from "@/lib/beta-access";
import { verifyPassword } from "@/lib/password";
import { prisma } from "@/lib/prisma";

const googleOauthDnsFallbackHost =
  process.env.NODE_ENV === "development" ? process.env.GOOGLE_OAUTH_DNS_FALLBACK_HOST?.trim() : undefined;
const googleOauthDnsFallbackTargets = new Set(["accounts.google.com", "oauth2.googleapis.com"]);

function isVerifiedShopHunterProfile(profile: Profile | undefined) {
  return profile !== undefined
    && normalizeEmail(profile.email) === SHOPHUNTER_ADMIN_EMAIL
    && "email_verified" in profile
    && profile.email_verified === true;
}

const googleOauthLookup: LookupFunction = (hostname, options, callback) => {
  const lookupHostname =
    googleOauthDnsFallbackHost && googleOauthDnsFallbackTargets.has(hostname)
      ? googleOauthDnsFallbackHost
      : hostname;

  dnsLookup(lookupHostname, options, callback);
};

export const authOptions: NextAuthOptions = {
  adapter: PrismaAdapter(prisma),
  session: {
    strategy: "jwt",
  },
  pages: {
    signIn: "/login",
  },
  providers: [
    CredentialsProvider({
      id: "credentials",
      name: "Email and password",
      credentials: {
        email: {
          label: "Email",
          type: "email",
        },
        password: {
          label: "Password",
          type: "password",
        },
      },
      authorize: async (credentials) => {
        const email = normalizeEmail(credentials?.email);
        const password = typeof credentials?.password === "string" ? credentials.password : "";

        if (!email || !password) {
          return null;
        }

        const user = await prisma.user.findUnique({
          where: {
            email,
          },
          include: {
            password: true,
          },
        });

        if (!user?.password?.hash) {
          return null;
        }

        const passwordIsValid = await verifyPassword(password, user.password.hash);

        if (!passwordIsValid) {
          return null;
        }

        return {
          id: user.id,
          name: user.name,
          email: user.email,
          image: user.image,
          plan: user.plan,
          emailAlertsEnabled: user.emailAlertsEnabled,
          slackWebhookUrl: user.slackWebhookUrl,
        };
      },
    }),
    GoogleProvider({
      clientId: process.env.GOOGLE_CLIENT_ID ?? "",
      clientSecret: process.env.GOOGLE_CLIENT_SECRET ?? "",
      ...(googleOauthDnsFallbackHost
        ? {
            httpOptions: {
              lookup: googleOauthLookup,
            },
          }
        : {}),
    }),
  ],
  callbacks: {
    signIn: async ({ user, account, profile }) => {
      if (normalizeEmail(user.email) !== SHOPHUNTER_ADMIN_EMAIL) return true;
      return account?.provider === "google" && isVerifiedShopHunterProfile(profile);
    },
    jwt: async ({ token, user, account, profile }) => {
      if (user) {
        token.id = user.id;
        token.plan = user.plan;
        token.emailAlertsEnabled = user.emailAlertsEnabled;
        token.slackWebhookUrl = user.slackWebhookUrl;
        if (normalizeEmail(user.email) === SHOPHUNTER_ADMIN_EMAIL) {
          token.shopHunterGoogleVerified = account?.provider === "google" && isVerifiedShopHunterProfile(profile);
        }
      }

      return token;
    },
    session: async ({ session, token }) => {
      if (session.user) {
        if (normalizeEmail(session.user.email) === SHOPHUNTER_ADMIN_EMAIL && token.shopHunterGoogleVerified !== true) {
          session.user.email = null;
        }
        session.user.id = token.id ?? "";
        session.user.plan = token.plan ?? "free";
        session.user.emailAlertsEnabled = token.emailAlertsEnabled ?? true;
        session.user.slackWebhookUrl = token.slackWebhookUrl ?? null;
      }

      return session;
    },
  },
  events: {
    signIn: async ({ user }) => {
      const normalizedEmail = normalizeEmail(user.email);

      if (!normalizedEmail || !user.id) {
        return;
      }

      await prisma.campaignClientAccess.updateMany({
        where: {
          normalizedEmail,
          OR: [
            {
              userId: null,
            },
            {
              userId: {
                not: user.id,
              },
            },
          ],
        },
        data: {
          userId: user.id,
        },
      });
    },
  },
};

export default NextAuth(authOptions);
