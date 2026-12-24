// Minimal relaunch shim for Squirrel.Mac's Electron -> Tauri macOS upgrade bridge.
//
// After Electron's Squirrel.Mac ShipIt replaces MemryNote.app on macOS 11+, it spawns
// `<App>/Contents/Frameworks/Squirrel.framework/Resources/ShipIt ___launch___ <bundlePath>`
// because the old ShipIt binary was deleted during the swap and NSWorkspace requires an
// on-disk executable. Without this shim, posix_spawn fails with ENOENT and the upgraded
// Tauri app never auto-restarts.
//
// Any invocation other than `___launch___ <existing-.app-dir>` logs and exits 0 so launchd
// KeepAlive jobs can never spin in a respawn loop.
#import <AppKit/AppKit.h>
#import <Foundation/Foundation.h>
#include <string.h>

static const char *kLaunchSignal = "___launch___";

int main(int argc, const char *argv[]) {
  @autoreleasepool {
    if (argc < 3 || strcmp(argv[1], kLaunchSignal) != 0) {
      NSLog(@"MemryNote Squirrel relaunch shim: ignoring non-launch invocation (argc=%d)", argc);
      return 0;
    }

    NSString *bundlePath = [NSString stringWithUTF8String:argv[2]];
    if (bundlePath.length == 0) {
      NSLog(@"MemryNote Squirrel relaunch shim: empty target bundle path");
      return 1;
    }

    BOOL isDir = NO;
    if (![[NSFileManager defaultManager] fileExistsAtPath:bundlePath isDirectory:&isDir] || !isDir) {
      NSLog(@"MemryNote Squirrel relaunch shim: target bundle missing at %@", bundlePath);
      return 1;
    }

    NSURL *bundleURL = [NSURL fileURLWithPath:bundlePath isDirectory:YES];
    NSWorkspaceOpenConfiguration *config = [NSWorkspaceOpenConfiguration configuration];
    config.activates = YES;

    dispatch_semaphore_t done = dispatch_semaphore_create(0);
    __block int exitCode = 0;

    [[NSWorkspace sharedWorkspace]
        openApplicationAtURL:bundleURL
               configuration:config
           completionHandler:^(NSRunningApplication *app, NSError *error) {
             if (error != nil || app == nil) {
               NSLog(@"MemryNote Squirrel relaunch shim: failed to launch %@: %@", bundleURL, error);
               exitCode = 1;
             } else {
               NSLog(@"MemryNote Squirrel relaunch shim: launched %@ (pid=%d)",
                     bundleURL, app.processIdentifier);
             }
             dispatch_semaphore_signal(done);
           }];

    dispatch_time_t timeout = dispatch_time(DISPATCH_TIME_NOW, (int64_t)(15 * NSEC_PER_SEC));
    if (dispatch_semaphore_wait(done, timeout) != 0) {
      NSLog(@"MemryNote Squirrel relaunch shim: timed out waiting for launch of %@", bundleURL);
      return 1;
    }

    return exitCode;
  }
}
