const fs = require("node:fs");
const path = require("node:path");
const {
  IOSConfig,
  withAppDelegate,
  withDangerousMod,
  withXcodeProject,
} = require("expo/config-plugins");

const SOURCE_NAME = "AitFabricCommits.mm";
const FUNCTION_NAME = "AitBoundFabricCommitRetries";
const FACTORY_CREATION = "    let factory = ExpoReactNativeFactory(delegate: delegate)\n";
const CALL = `    ${FUNCTION_NAME}()\n`;
const DECLARATION = `void ${FUNCTION_NAME}(void);`;

// Creating the factory installs RN's stable feature flags and starts nothing, so this is
// the point to replace them.
function configureFabricCommitsAppDelegate(contents) {
  if (contents.split(FACTORY_CREATION).length === 2) {
    if (!contents.includes(FUNCTION_NAME)) {
      return contents.replace(FACTORY_CREATION, FACTORY_CREATION + CALL);
    }
    if (contents.includes(FACTORY_CREATION + CALL) && contents.split(FUNCTION_NAME).length === 2) {
      return contents;
    }
  }
  throw new Error("Unexpected Expo AppDelegate for iOS Fabric feature flags");
}

function configureFabricCommitsBridgingHeader(contents) {
  if (contents.includes(DECLARATION)) return contents;
  return `${contents.trimEnd()}\n${DECLARATION}\n`;
}

function withFabricCommitsAppDelegate(config) {
  return withAppDelegate(config, (modConfig) => {
    if (modConfig.modResults.language !== "swift") {
      throw new Error("iOS Fabric feature flags require a Swift AppDelegate");
    }
    modConfig.modResults.contents = configureFabricCommitsAppDelegate(
      modConfig.modResults.contents,
    );
    return modConfig;
  });
}

function withFabricCommitsBridgingHeader(config) {
  return withDangerousMod(config, [
    "ios",
    async (modConfig) => {
      const projectRoot = modConfig.modRequest.projectRoot;
      const headerPath = path.join(
        IOSConfig.Paths.getSourceRoot(projectRoot),
        `${IOSConfig.XcodeUtils.getProjectName(projectRoot)}-Bridging-Header.h`,
      );
      const contents = fs.readFileSync(headerPath, "utf8");
      fs.writeFileSync(headerPath, configureFabricCommitsBridgingHeader(contents));
      return modConfig;
    },
  ]);
}

// The xcode library does not know the .mm extension: it writes an "unknown" file type with
// literal "undefined" attributes, and labels the build file "in Resources".
function declareObjectiveCpp(project, filePath) {
  const references = project.pbxFileReferenceSection();
  const id = Object.keys(references).find(
    (key) => references[key].path?.replaceAll('"', "") === filePath,
  );
  references[id].lastKnownFileType = "sourcecode.cpp.objcpp";
  references[id].fileEncoding = 4;
  delete references[id].explicitFileType;

  const comment = `${SOURCE_NAME} in Sources`;
  const buildFiles = project.pbxBuildFileSection();
  for (const [key, buildFile] of Object.entries(buildFiles)) {
    if (buildFile.fileRef === id) buildFiles[`${key}_comment`] = comment;
  }
  for (const phase of Object.values(project.hash.project.objects.PBXSourcesBuildPhase)) {
    for (const file of phase.files ?? []) {
      if (buildFiles[file.value]?.fileRef === id) file.comment = comment;
    }
  }
}

// React is a prebuilt framework and a new pod would change Podfile.lock, so the override
// is compiled into the app target.
function withFabricCommitsSource(config) {
  return withXcodeProject(config, (modConfig) => {
    const { projectRoot, platformProjectRoot } = modConfig.modRequest;
    const filePath = `${IOSConfig.XcodeUtils.getProjectName(projectRoot)}/${SOURCE_NAME}`;
    modConfig.modResults = IOSConfig.XcodeProjectFile.createBuildSourceFile({
      project: modConfig.modResults,
      nativeProjectRoot: platformProjectRoot,
      filePath,
      fileContents: fs.readFileSync(path.join(__dirname, "ios", SOURCE_NAME), "utf8"),
      overwrite: true,
    });
    declareObjectiveCpp(modConfig.modResults, filePath);
    return modConfig;
  });
}

module.exports = (config) =>
  withFabricCommitsSource(withFabricCommitsBridgingHeader(withFabricCommitsAppDelegate(config)));
module.exports.configureFabricCommitsAppDelegate = configureFabricCommitsAppDelegate;
module.exports.configureFabricCommitsBridgingHeader = configureFabricCommitsBridgingHeader;
