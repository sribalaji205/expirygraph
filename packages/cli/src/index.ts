export {
  ConfigError,
  type ConfigFormat,
  type ConfigLimits,
  checkTree,
  DEFAULT_CONFIG_LIMITS,
  detectFormat,
  type LoadedConfig,
  loadConfigFile,
  MAX_CONFIG_BYTES,
  MAX_CONFIG_DEPTH,
  MAX_CONFIG_NODES,
  MAX_YAML_ALIASES,
  parseConfigText,
} from "./config.js";
export { type ConfigDocument, classifyDocument, evaluateDocument } from "./evaluate.js";
export { mermaidGraph } from "./graph.js";
export { type CliIO, main, processIO } from "./main.js";
export { EXIT, exitCodeFor, jsonReport, REPORT_SCHEMA_VERSION, textReport } from "./report.js";
export { buildSimulation, simulationJson, simulationText } from "./simulate.js";
export { VERSION } from "./version.js";
