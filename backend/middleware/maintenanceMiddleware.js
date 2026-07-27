import jwt from "jsonwebtoken";
import User from "../models/User.js";
import Settings from "../models/Settings.js";
import { fail } from "../utils/apiResponse.js";

// Paths that must always stay reachable, even in maintenance mode:
// - /api/admin  -> already gated by protect + adminOnly, so only admins get through
// - /api/auth   -> admins (and users checking session state) still need to log in / log out
// - /api/settings/status -> lets the frontend know maintenance is on before the user logs in
const ALWAYS_ALLOWED_PREFIXES = ["/api/admin", "/api/auth", "/api/settings/status"];

export const checkMaintenance = async (req, res, next) => {
  try {
    if (ALWAYS_ALLOWED_PREFIXES.some((prefix) => req.path.startsWith(prefix))) {
      return next();
    }

    const settings = await Settings.findOne({}).select("maintenanceMode");
    if (!settings?.maintenanceMode) {
      return next();
    }

    // Maintenance is ON. Figure out (without requiring it) whether this request
    // belongs to an admin, so admins can keep using the site to manage things.
    let role = null;
    try {
      const bearer = req.headers.authorization?.startsWith("Bearer ")
        ? req.headers.authorization.split(" ")[1]
        : null;
      const token = req.cookies?.token || bearer;
      if (token) {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        const user = await User.findById(decoded.id).select("role isActive");
        if (user?.isActive) role = user.role;
      }
    } catch (_) {
      // invalid/expired token during maintenance check -> treat as guest
    }

    if (role === "admin") {
      return next();
    }

    return fail(res, 503, "We're currently performing scheduled maintenance. Please check back shortly.");
  } catch (error) {
    next(error);
  }
};