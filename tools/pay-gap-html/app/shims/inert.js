// Stand-ins for the parts of the Meridian app that cannot exist in the single-file page: the saved
// project, the local record (SQLite), accounts, the document builder, the other modules' stores.
// Each answers "nothing here" so the screens that import them render and never reach a network,
// a worker or any storage.
import { defineStore } from "pinia";
import { ref } from "vue";

const none = async () => null;
const inertObject = () => new Proxy({}, { get: (_t, k) => (k === "then" ? undefined : none) });

export const ProjectRegistryService = inertObject();
export const sqliteWorkerService = new Proxy({ status: { available: false } }, {
  get: (t, k) => (k in t ? t[k] : k === "then" ? undefined : none),
});
export const compileProjectToCsv = async () => ({ csv: "", report: null });
export const liveGenerationFor = async () => ({ generation: null, error: "unavailable" });
export const buildAnalysisCsvFromRecord = async () => ({ error: "unavailable" });
export const stampVerifiedGridVersions = (x) => x;

export const SCHEMA_VERSION = 0;
export const migrateState = (x) => x;
export const encryptState = async () => { throw new Error("saving is not available in this page"); };
export const decryptState = async () => { throw new Error("loading is not available in this page"); };
export const downloadFile = () => { throw new Error("downloads are not available in this page"); };

export class PdfReportService {
  constructor() { throw new Error("documents are not available in this page"); }
}

function inertStore(id, fields = {}) {
  return defineStore(id, () => {
    const state = {};
    for (const [k, v] of Object.entries(fields)) state[k] = ref(v);
    return state;
  });
}
export const useOrganizationStore = inertStore("organization", { project: null, activeProject: null, projectId: null, orgName: "", agencySettings: {} });
export const useCompensationStore = inertStore("compensation", { jobs: [], rows: [] });
export const useEvaluationStore = inertStore("evaluation", { jobs: [], grid: null });
export const useAuditStore = inertStore("audit", { entries: [] });
export const useJournalStore = defineStore("journal", () => ({ entries: ref([]), addNote() {} }));
export const useLegislativeStore = inertStore("legislative", { exercise: null, settings: {} });
export const useAuthStore = inertStore("auth", { user: null, isPartner: false, isAuthenticated: false });
