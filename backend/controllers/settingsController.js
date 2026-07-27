import Settings from "../models/Settings.js";
import { ok } from "../utils/apiResponse.js";

// Public, unauthenticated endpoint so the frontend can detect maintenance mode
// before a user is logged in (e.g. to show a maintenance screen on "/").
export const getPublicSettings = async (req, res, next) => {
    try {
        const settings = await Settings.findOne({}).select("maintenanceMode siteName supportEmail maintenanceMessage");
        ok(res, "Settings fetched", {
            maintenanceMode: Boolean(settings?.maintenanceMode),
            siteName: settings?.siteName || "Boost Guru SMM",
            supportEmail: settings?.supportEmail || "",
            maintenanceMessage: settings?.maintenanceMessage || "We are currently performing scheduled maintenance. Please check back shortly."
        });
    } catch (error) {
        next(error);
    }
};