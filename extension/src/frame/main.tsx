import { createRoot } from "react-dom/client";

import { LANG } from "../shared/i18n";
import { App } from "./App";
import "./frame.css";

document.documentElement.lang = LANG;
createRoot(document.getElementById("root")!).render(<App />);
