import { Link } from "react-router-dom";
import { Wrench, Sparkles, ArrowRight } from "lucide-react";

const Maintenance = ({ siteName, supportEmail, maintenanceMessage }) => (
    <div className="app-bg flex min-h-screen items-center justify-center p-4">
        <style>{`
      @keyframes maint-spin-slow {
        from { transform: rotate(0deg); }
        to   { transform: rotate(360deg); }
      }
      @keyframes maint-pulse {
        0%, 100% {
          filter: drop-shadow(0 0 4px #a78bfa) drop-shadow(0 0 8px #7c3aed);
          opacity: 1;
        }
        50% {
          filter: drop-shadow(0 0 10px #c4b5fd) drop-shadow(0 0 20px #7c3aed);
          opacity: 0.85;
        }
      }
    `}</style>

        <div className="glass w-full max-w-lg rounded-2xl p-8 text-center">
            <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-gradient-to-r from-brand to-ocean shadow-glow">
                <Wrench className="h-8 w-8 text-white" style={{ animation: "maint-spin-slow 6s linear infinite" }} />
            </div>

            <div className="mb-2 flex items-center justify-center gap-2 text-xs font-semibold uppercase tracking-wider text-brand">
                <Sparkles className="h-4 w-4" style={{ animation: "maint-pulse 2.4s ease-in-out infinite" }} />
                {siteName || "Our platform"}
            </div>

            <h1 className="text-2xl font-bold text-white sm:text-3xl">We'll be right back</h1>
            <p className="mt-3 text-sm leading-relaxed text-slate-400">
                {maintenanceMessage || "We're currently performing scheduled maintenance to improve your experience. Please check back shortly — this won't take long."}
            </p>

            {supportEmail ? (
                <p className="mt-5 text-xs text-slate-500">
                    Need urgent help? Reach us at{" "}
                    <a href={`mailto:${supportEmail}`} className="text-brand hover:underline">
                        {supportEmail}
                    </a>
                </p>
            ) : null}

            <div className="mt-6 flex items-center justify-center gap-3">
                <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="btn-primary"
                >
                    Try again <ArrowRight size={16} />
                </button>
                <Link to="/login" className="btn-secondary">
                    Admin login
                </Link>
            </div>
        </div>
    </div>
);

export default Maintenance;