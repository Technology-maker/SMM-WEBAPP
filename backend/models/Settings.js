import mongoose from "mongoose";

const settingsSchema = new mongoose.Schema(
  {
    siteName: {
      type: String,
      default: "BOOST GURU SMM"
    },
    currency: {
      type: String,
      default: "INR"
    },
    minDeposit: {
      type: Number,
      default: 20
    },
    maintenanceMode: {
      type: Boolean,
      default: false
    },
    maintenanceMessage: {
      type: String,
      default: "We are currently performing scheduled maintenance. Please check back shortly."
    },
    supportEmail: {
      type: String,
      default: "support@smmpanel.local"
    },
    providerMarkupPercent: {
      type: Number,
      default: 25
    }
  },
  { timestamps: true }
);

const Settings = mongoose.model("Settings", settingsSchema);
export default Settings;
