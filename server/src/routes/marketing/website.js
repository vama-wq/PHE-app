// Marketing dashboard: the "website" tab's own API, mounted at /api/marketing/website.
// The parent router (./index.js) already requires the owner's login for everything here.
// Read the database with getDB() from '../../db'. No hard deletes; no WhatsApp, Zalo, SMS or Zoho sends.
const router = require('express').Router();

module.exports = router;
