import { createWorkspaceRulesStore } from "@/stores/workspaceRules";

import type { HeaderRule } from "@/agent/types";
export type { HeaderRule };

export const useHeadersStore = createWorkspaceRulesStore<HeaderRule>("zynlex-header-rules");
