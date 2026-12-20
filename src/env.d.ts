/// <reference path="../.astro/types.d.ts" />
/// <reference types="astro/client" />
declare namespace App {
  interface Locals {
    SITE_URL: string
    RSS_URL: string
    RSS_PREFIX: string
    clientIp?: string
    isBot?: boolean
    TURNSTILE_SITE_KEY?: string
    TURNSTILE_ENABLED?: boolean
  }
}
