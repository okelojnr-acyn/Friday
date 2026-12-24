// A small, self-contained stroke-icon set -- no external icon library
// dependency. Covers the registry's app icons (target, receipt, kanban)
// plus the handful of chrome icons the shell needs.

export type IconName =
  | "phone"
  | "utensils"
  | "bed"
  | "flame"
  | "target"
  | "receipt"
  | "kanban"
  | "apps"
  | "logout"
  | "user"
  | "plus"
  | "search"
  | "close"
  | "chevron-down"
  | "clock"
  | "box"
  | "barcode"
  | "app-window"
  | "arrow-up-right"
  | "trend-up"
  | "ticket"
  | "wallet"
  | "calendar"
  | "message-circle"
  | "mail"
  | "credit-card"
  | "database"
  | "link-2"
  | "key"
  | "shield-check"
  | "history"
  | "percent"
  | "ledger"
  | "users"
  | "truck"
  | "upload"
  | "funnel"
  | "invoice"
  | "calculator"
  | "chain"
  | "storefront"
  | "home"
  | "sparkle"
  | "send"
  | "mic"
  | "till"
  | "bell";

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const common = {
    width: size,
    height: size,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    strokeWidth: 1.8,
    strokeLinecap: "round" as const,
    strokeLinejoin: "round" as const,
  };

  switch (name) {
    case "phone":
      return (
        <svg {...common}>
          <rect x="7" y="2.5" width="10" height="19" rx="2.2" />
          <path d="M11 18.5h2" />
        </svg>
      );
    case "target":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
          <circle cx="12" cy="12" r="4" />
          <circle cx="12" cy="12" r="0.5" fill="currentColor" />
        </svg>
      );
    case "receipt":
      return (
        <svg {...common}>
          <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z" />
          <path d="M9 8h6M9 12h6" />
        </svg>
      );
    case "kanban":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="4" height="16" rx="1" />
          <rect x="10" y="4" width="4" height="10" rx="1" />
          <rect x="16" y="4" width="4" height="13" rx="1" />
        </svg>
      );
    case "apps":
      return (
        <svg {...common}>
          <rect x="4" y="4" width="6" height="6" rx="1" />
          <rect x="14" y="4" width="6" height="6" rx="1" />
          <rect x="4" y="14" width="6" height="6" rx="1" />
          <rect x="14" y="14" width="6" height="6" rx="1" />
        </svg>
      );
    case "logout":
      return (
        <svg {...common}>
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <path d="M16 17l5-5-5-5" />
          <path d="M21 12H9" />
        </svg>
      );
    case "user":
      return (
        <svg {...common}>
          <circle cx="12" cy="8" r="4" />
          <path d="M4 20c0-4 4-6 8-6s8 2 8 6" />
        </svg>
      );
    case "plus":
      return (
        <svg {...common}>
          <path d="M12 5v14M5 12h14" />
        </svg>
      );
    case "search":
      return (
        <svg {...common}>
          <circle cx="11" cy="11" r="7" />
          <path d="M21 21l-4.3-4.3" />
        </svg>
      );
    case "close":
      return (
        <svg {...common}>
          <path d="M18 6 6 18M6 6l12 12" />
        </svg>
      );
    case "chevron-down":
      return (
        <svg {...common}>
          <path d="m6 9 6 6 6-6" />
        </svg>
      );
    case "clock":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l3 2" />
        </svg>
      );
    case "box":
      return (
        <svg {...common}>
          <path d="M3 8l9-5 9 5-9 5-9-5z" />
          <path d="M3 8v8l9 5 9-5V8" />
          <path d="M12 13v8" />
        </svg>
      );
    case "barcode":
      return (
        <svg {...common}>
          <path d="M4 5v14M8 5v14M11 5v14M15 5v14M18 5v14M21 5v14" />
        </svg>
      );
    case "arrow-up-right":
      return (
        <svg {...common}>
          <path d="M7 17 17 7M9 7h8v8" />
        </svg>
      );
    case "trend-up":
      return (
        <svg {...common}>
          <path d="M3 17l6-6 4 4 8-8" />
          <path d="M15 7h6v6" />
        </svg>
      );
    case "ticket":
      return (
        <svg {...common}>
          <path d="M3 9a2 2 0 0 0 0 4v2a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-2a2 2 0 0 1 0-4V7a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v2z" />
          <path d="M10 6v12" strokeDasharray="2 2" />
        </svg>
      );
    case "wallet":
      return (
        <svg {...common}>
          <rect x="3" y="6" width="18" height="13" rx="2" />
          <path d="M3 10h18" />
          <circle cx="16" cy="14" r="1.2" fill="currentColor" stroke="none" />
          <path d="M7 6V5a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1" />
        </svg>
      );
    case "calendar":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="16" rx="2" />
          <path d="M3 10h18M8 3v4M16 3v4" />
        </svg>
      );
    case "bell":
      return (
        <svg {...common}>
          <path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
          <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
        </svg>
      );
    case "message-circle":
      return (
        <svg {...common}>
          <path d="M21 12a8 8 0 1 1-3.2-6.4L21 4l-1 4.2A7.9 7.9 0 0 1 21 12z" />
          <path d="M8 11h.01M12 11h.01M16 11h.01" />
        </svg>
      );
    case "credit-card":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 10h18M7 15h4" />
        </svg>
      );
    case "database":
      return (
        <svg {...common}>
          <ellipse cx="12" cy="5.5" rx="8" ry="3" />
          <path d="M4 5.5V12c0 1.7 3.6 3 8 3s8-1.3 8-3V5.5" />
          <path d="M4 12v6.5c0 1.7 3.6 3 8 3s8-1.3 8-3V12" />
        </svg>
      );
    case "link-2":
      return (
        <svg {...common}>
          <path d="M9 17H7a5 5 0 0 1 0-10h2M15 7h2a5 5 0 0 1 0 10h-2" />
          <path d="M8 12h8" />
        </svg>
      );
    case "key":
      return (
        <svg {...common}>
          <circle cx="8" cy="15" r="4" />
          <path d="M11 12l9-9M17 6l2 2M14 9l2 2" />
        </svg>
      );
    case "mail":
      return (
        <svg {...common}>
          <rect x="3" y="5" width="18" height="14" rx="2" />
          <path d="M3 7l9 6 9-6" />
        </svg>
      );
    case "shield-check":
      return (
        <svg {...common}>
          <path d="M12 3l8 3.5v5c0 5-3.5 8-8 9.5-4.5-1.5-8-4.5-8-9.5v-5L12 3z" />
          <path d="M9 12l2.2 2.2L15.5 10" />
        </svg>
      );
    case "history":
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="8" />
          <path d="M12 8v4l2.5 1.5" />
          <path d="M3.5 9.5 2 8l-.5 2.5" />
        </svg>
      );
    case "percent":
      return (
        <svg {...common}>
          <path d="M19 5 5 19" />
          <circle cx="7" cy="7" r="2.2" />
          <circle cx="17" cy="17" r="2.2" />
        </svg>
      );
    case "ledger":
      return (
        <svg {...common}>
          <path d="M5 4h11a2 2 0 0 1 2 2v14H7a2 2 0 0 1-2-2V4Z" />
          <path d="M5 4a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2" />
          <path d="M9 9h6M9 13h6" />
        </svg>
      );
    case "users":
      return (
        <svg {...common}>
          <circle cx="9" cy="8" r="3.2" />
          <path d="M3.5 19c0-3.3 2.5-5.5 5.5-5.5s5.5 2.2 5.5 5.5" />
          <path d="M16 8.3a3 3 0 0 1 0 5.8" />
          <path d="M19 19c0-2.6-1.6-4.6-3.8-5.3" />
        </svg>
      );
    case "truck":
      return (
        <svg {...common}>
          <path d="M3 7h11v9H3z" />
          <path d="M14 10h4l3 3v3h-7z" />
          <circle cx="7" cy="18" r="1.6" />
          <circle cx="17.5" cy="18" r="1.6" />
        </svg>
      );
    case "upload":
      return (
        <svg {...common}>
          <path d="M12 16V4M7 9l5-5 5 5" />
          <path d="M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />
        </svg>
      );
    case "funnel":
      return (
        <svg {...common}>
          <path d="M4 5h16l-6 7.5V19l-4-2v-4.5L4 5Z" />
        </svg>
      );
    case "invoice":
      return (
        <svg {...common}>
          <path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z" />
          <path d="M14.2 8.2c-.4-.6-1.2-1-2.2-1-1.3 0-2.2.7-2.2 1.6 0 2 4.4 1.2 4.4 3.3 0 1-.9 1.7-2.2 1.7-1 0-1.9-.4-2.3-1.1" />
          <path d="M12 6v1.2M12 13.8V15" />
        </svg>
      );
    case "calculator":
      return (
        <svg {...common}>
          <rect x="5" y="3" width="14" height="18" rx="2" />
          <rect x="8" y="6" width="8" height="3.5" rx="0.6" />
          <path d="M8.5 13h.01M12 13h.01M15.5 13h.01M8.5 16.5h.01M12 16.5h.01M15.5 16.5h.01" strokeWidth={2.4} />
        </svg>
      );
    case "chain":
      return (
        <svg {...common}>
          <rect x="2.5" y="9" width="9" height="6" rx="3" transform="rotate(-35 7 12)" />
          <rect x="12.5" y="9" width="9" height="6" rx="3" transform="rotate(-35 17 12)" />
          <path d="M9.6 13.6l4.8-3.2" />
        </svg>
      );
    case "storefront":
      return (
        <svg {...common}>
          <path d="M4 9.5V20h16V9.5" />
          <path d="M3 9.5 4.5 4h15L21 9.5a2.5 2.5 0 0 1-4.5 1.4 2.5 2.5 0 0 1-4.5 0 2.5 2.5 0 0 1-4.5 0A2.5 2.5 0 0 1 3 9.5Z" />
          <path d="M10 20v-5h4v5" />
        </svg>
      );
    case "utensils":
      return (
        <svg {...common}>
          <path d="M7 3v8a2 2 0 0 0 2 2h0v8" />
          <path d="M5 3v6M9 3v6M11 3v8a2 2 0 0 1-2 2" />
          <path d="M17 21V3c-2 1.5-3 4-3 7v4h3" />
        </svg>
      );
    case "bed":
      return (
        <svg {...common}>
          <path d="M3 19V6M3 15h18v4M21 15v-3a3 3 0 0 0-3-3h-8v6" />
          <circle cx="7" cy="11" r="2" />
        </svg>
      );
    case "flame":
      return (
        <svg {...common}>
          <path d="M12 21a6 6 0 0 0 6-6c0-4-3-6-4-10-1 3-2 4-4 5-1.5 1-4 2.5-4 5a6 6 0 0 0 6 6Z" />
          <path d="M12 21a2.5 2.5 0 0 1-2.5-2.5c0-1.7 1.4-2.4 2.5-4.5 1.1 2.1 2.5 2.8 2.5 4.5A2.5 2.5 0 0 1 12 21Z" />
        </svg>
      );
    case "home":
      return (
        <svg {...common}>
          <path d="M4 10.5 12 4l8 6.5V20H4z" />
          <path d="M10 20v-5h4v5" />
        </svg>
      );
    case "sparkle":
      return (
        <svg {...common}>
          <path d="M12 3.5 13.8 9a2 2 0 0 0 1.3 1.3L20.5 12l-5.4 1.7a2 2 0 0 0-1.3 1.3L12 20.5 10.2 15a2 2 0 0 0-1.3-1.3L3.5 12l5.4-1.7A2 2 0 0 0 10.2 9L12 3.5Z" />
        </svg>
      );
    case "mic":
      return (
        <svg {...common}>
          <rect x="9" y="3" width="6" height="11" rx="3" />
          <path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21" />
        </svg>
      );
    case "send":
      return (
        <svg {...common}>
          <path d="M4 12 20 4l-5 16-3-7-8-1Z" />
          <path d="m12 13 8-9" />
        </svg>
      );
    case "till":
      return (
        <svg {...common}>
          <rect x="3" y="12" width="18" height="8" rx="1.5" />
          <path d="M6 12V6h8v6M14 8.5h3.5L19 12" />
          <path d="M7 16h2M11 16h2M15 16h2" />
        </svg>
      );
    case "app-window":
    default:
      return (
        <svg {...common}>
          <rect x="3" y="4" width="18" height="16" rx="2" />
          <path d="M3 9h18" />
        </svg>
      );
  }
}
