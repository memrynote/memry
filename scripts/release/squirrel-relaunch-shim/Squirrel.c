/* Placeholder Mach-O dylib so Squirrel.framework is a valid versioned macOS framework bundle
 * for codesign --verify --strict and Apple notarization. Never loaded at runtime. */
void memry_squirrel_relaunch_shim_bundle_stub(void) {}
