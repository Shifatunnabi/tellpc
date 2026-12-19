// Lets the app be installed on the home screen. Nothing is cached: the app
// always loads fresh from the relay, and screenshots never touch storage.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));
