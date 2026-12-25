#import <Foundation/Foundation.h>
#import <AppKit/AppKit.h>
#import <WebKit/WebKit.h>
#import <CoreGraphics/CoreGraphics.h>
#import <Vision/Vision.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>

// Industry-standard macOS Cocoa fix for Tauri/Electron overlay windows:
// WKWebView returns NO from acceptsFirstMouse: by default, causing macOS AppKit to swallow
// the very first click+drag after a global hotkey or cross-monitor switch.
@implementation WKWebView (TransShotXFirstMouse)
- (BOOL)acceptsFirstMouse:(NSEvent *)event {
    (void)event;
    return YES;
}
@end

static WKWebView* find_wkwebview(NSView* view) {
    if (!view) return nil;
    if ([view isKindOfClass:[WKWebView class]]) {
        return (WKWebView*)view;
    }
    for (NSView* sub in view.subviews) {
        WKWebView* found = find_wkwebview(sub);
        if (found) return found;
    }
    return nil;
}

void transshotx_macos_focus_overlay_webview(void* ns_window_ptr) {
    if (!ns_window_ptr) return;
    @autoreleasepool {
        NSWindow* win = (__bridge NSWindow*)ns_window_ptr;
        [NSApp activateIgnoringOtherApps:YES];
        [win makeKeyAndOrderFront:nil];
        WKWebView* webview = find_wkwebview(win.contentView);
        if (webview) {
            [win makeFirstResponder:webview];
        } else if (win.contentView) {
            [win makeFirstResponder:win.contentView];
        }
        // Re-assert key window + first responder on next runloop tick so Accessory apps
        // reliably deliver the very first Space/Esc/C keydown without needing a mouse click.
        dispatch_async(dispatch_get_main_queue(), ^{
            [NSApp activateIgnoringOtherApps:YES];
            [win makeKeyAndOrderFront:nil];
            WKWebView* wv = find_wkwebview(win.contentView);
            if (wv) {
                [win makeFirstResponder:wv];
            }
        });
    }
}

char* transshotx_macos_vision_ocr(const uint8_t* rgba, uint32_t width, uint32_t height) {
    if (!rgba || width == 0 || height == 0) {
        return strdup("[]");
    }

    @autoreleasepool {
        size_t bytesPerRow = (size_t)width * 4;
        size_t totalBytes = bytesPerRow * (size_t)height;

        CGColorSpaceRef colorSpace = CGColorSpaceCreateDeviceRGB();
        CGDataProviderRef provider = CGDataProviderCreateWithData(NULL, rgba, totalBytes, NULL);
        CGImageRef cgImage = CGImageCreate(
            width,
            height,
            8,
            32,
            bytesPerRow,
            colorSpace,
            kCGBitmapByteOrder32Big | kCGImageAlphaPremultipliedLast,
            provider,
            NULL,
            false,
            kCGRenderingIntentDefault
        );

        CGDataProviderRelease(provider);
        CGColorSpaceRelease(colorSpace);

        if (!cgImage) {
            return strdup("[]");
        }

        NSMutableArray* results = [NSMutableArray array];

        VNRecognizeTextRequest* request = [[VNRecognizeTextRequest alloc] initWithCompletionHandler:^(VNRequest* req, NSError* error) {
            if (error || !req.results) return;
            for (VNRecognizedTextObservation* obs in req.results) {
                VNRecognizedText* candidate = [[obs topCandidates:1] firstObject];
                if (!candidate || candidate.string.length == 0) continue;

                CGRect box = obs.boundingBox;
                // Convert Vision bottom-left normalized coords to top-left normalized coords
                double x = box.origin.x;
                double y = 1.0 - box.origin.y - box.size.height;
                double w = box.size.width;
                double h = box.size.height;

                [results addObject:@{
                    @"text": candidate.string,
                    @"x": @(x),
                    @"y": @(y),
                    @"w": @(w),
                    @"h": @(h),
                    @"confidence": @(candidate.confidence)
                }];
            }
        }];

        request.recognitionLevel = VNRequestTextRecognitionLevelAccurate;
        request.usesLanguageCorrection = YES;

        if ([request respondsToSelector:@selector(setAutomaticallyDetectsLanguage:)]) {
            [request setValue:@YES forKey:@"automaticallyDetectsLanguage"];
        } else {
            request.recognitionLanguages = @[
                @"zh-Hans", @"zh-Hant", @"en-US", @"ja-JP", @"ko-KR",
                @"fr-FR", @"de-DE", @"es-ES", @"ru-RU"
            ];
        }

        VNImageRequestHandler* handler = [[VNImageRequestHandler alloc] initWithCGImage:cgImage options:@{}];
        NSError* performError = nil;
        [handler performRequests:@[request] error:&performError];
        CGImageRelease(cgImage);

        if (performError || results.count == 0) {
            return strdup("[]");
        }

        NSError* jsonError = nil;
        NSData* jsonData = [NSJSONSerialization dataWithJSONObject:results options:0 error:&jsonError];
        if (jsonError || !jsonData) {
            return strdup("[]");
        }

        NSString* jsonStr = [[NSString alloc] initWithData:jsonData encoding:NSUTF8StringEncoding];
        const char* utf8 = [jsonStr UTF8String];
        return utf8 ? strdup(utf8) : strdup("[]");
    }
}

void transshotx_free_cstring(char* ptr) {
    if (ptr) {
        free(ptr);
    }
}

#import <stdatomic.h>
#import <time.h>

static _Atomic int64_t g_transshotx_last_scroll_ms = 0;
static id g_transshotx_scroll_monitor = nil;

static int64_t transshotx_now_ms_monotonic(void) {
    struct timespec ts;
    clock_gettime(CLOCK_UPTIME_RAW, &ts);
    return (int64_t)ts.tv_sec * 1000LL + (int64_t)(ts.tv_nsec / 1000000LL);
}

void transshotx_macos_set_window_capture_excluded(void* ns_window_ptr, bool excluded) {
    if (!ns_window_ptr) return;
    NSWindow* win = (__bridge NSWindow*)ns_window_ptr;
    [win setSharingType:(excluded ? NSWindowSharingNone : NSWindowSharingReadOnly)];
}

void transshotx_macos_disable_window_transitions(void* ns_window_ptr) {
    if (!ns_window_ptr) return;
    NSWindow* win = (__bridge NSWindow*)ns_window_ptr;
    [win setAnimationBehavior:NSWindowAnimationBehaviorNone];
}

void transshotx_macos_configure_overlay_window(void* ns_window_ptr, bool activate_app) {
    if (!ns_window_ptr) return;
    @autoreleasepool {
        if (activate_app) {
            [NSApp activateIgnoringOtherApps:YES];
        }
        NSWindow* win = (__bridge NSWindow*)ns_window_ptr;
        // NSScreenSaverWindowLevel (1000) > NSMainMenuWindowLevel (24) > NSDockWindowLevel (20)
        [win setLevel:NSScreenSaverWindowLevel];
        [win setCollectionBehavior:(NSWindowCollectionBehaviorCanJoinAllSpaces |
                                    NSWindowCollectionBehaviorStationary |
                                    NSWindowCollectionBehaviorFullScreenAuxiliary)];
        [win setAcceptsMouseMovedEvents:YES];
        [win setAnimationBehavior:NSWindowAnimationBehaviorNone];
        if (activate_app) {
            transshotx_macos_focus_overlay_webview(ns_window_ptr);
        }
    }
}

void transshotx_macos_elevate_window_level(void* ns_window_ptr, intptr_t level) {
    if (!ns_window_ptr) return;
    NSWindow* win = (__bridge NSWindow*)ns_window_ptr;
    [win setLevel:(NSWindowLevel)level];
    [win setCollectionBehavior:(NSWindowCollectionBehaviorCanJoinAllSpaces |
                                NSWindowCollectionBehaviorStationary |
                                NSWindowCollectionBehaviorFullScreenAuxiliary)];
}

void transshotx_macos_set_scroll_monitor_active(bool active) {
    dispatch_async(dispatch_get_main_queue(), ^{
        if (active) {
            if (!g_transshotx_scroll_monitor) {
                g_transshotx_scroll_monitor = [NSEvent addGlobalMonitorForEventsMatchingMask:NSEventMaskScrollWheel
                                                                                     handler:^(NSEvent* _Nonnull event) {
                    (void)event;
                    atomic_store(&g_transshotx_last_scroll_ms, transshotx_now_ms_monotonic());
                }];
            }
        } else {
            if (g_transshotx_scroll_monitor) {
                [NSEvent removeMonitor:g_transshotx_scroll_monitor];
                g_transshotx_scroll_monitor = nil;
            }
            atomic_store(&g_transshotx_last_scroll_ms, 0);
        }
    });
}

int64_t transshotx_macos_last_scroll_ms(void) {
    int64_t last = atomic_load(&g_transshotx_last_scroll_ms);
    if (last <= 0) return -1;
    int64_t diff = transshotx_now_ms_monotonic() - last;
    return diff >= 0 ? diff : 0;
}

/// Industry-standard macOS window enumeration (CleanShot X / Shottr / Snipaste):
/// Direct CGWindowListCopyWindowInfo in front-to-back Z-order (~1ms), including
/// frameless / Electron / Chrome / WeChat / game windows with empty kCGWindowName.
char* transshotx_macos_list_visible_windows_json(void) {
    @autoreleasepool {
        CGWindowListOption opts = kCGWindowListOptionOnScreenOnly | kCGWindowListExcludeDesktopElements;
        CFArrayRef rawList = CGWindowListCopyWindowInfo(opts, kCGNullWindowID);
        if (!rawList) return strdup("[]");

        NSArray* list = (__bridge_transfer NSArray*)rawList;
        NSMutableArray* results = [NSMutableArray arrayWithCapacity:list.count];

        for (NSDictionary* info in list) {
            NSNumber* layerNum = info[(id)kCGWindowLayer];
            int layer = layerNum ? layerNum.intValue : 0;
            // Include standard app windows (0) and floating utility/PiP windows (3).
            // Our capture overlay (level 1000) and scroll HUD (level 1001) are excluded automatically.
            if (layer != 0 && layer != 3) continue;

            NSNumber* alphaNum = info[(id)kCGWindowAlpha];
            if (alphaNum && alphaNum.doubleValue <= 0.01) continue;

            NSString* title = info[(id)kCGWindowName] ?: @"";
            if ([title isEqualToString:@"TransShotX Capture"] ||
                [title isEqualToString:@"TransShotX Scroll Capture"] ||
                [title isEqualToString:@"TransShotX Toast"]) {
                continue;
            }

            NSString* owner = info[(id)kCGWindowOwnerName] ?: @"";
            if ([owner isEqualToString:@"Window Server"] ||
                [owner isEqualToString:@"Dock"] ||
                [owner isEqualToString:@"Wallpaper"] ||
                [owner isEqualToString:@"Control Center"] ||
                [owner isEqualToString:@"Notification Center"] ||
                [owner isEqualToString:@"Spotlight"] ||
                [owner isEqualToString:@"WindowManager"]) {
                continue;
            }

            NSDictionary* boundsDict = info[(id)kCGWindowBounds];
            if (!boundsDict) continue;
            CGRect rect = CGRectZero;
            if (!CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)boundsDict, &rect)) {
                continue;
            }
            if (rect.size.width < 40.0 || rect.size.height < 40.0) continue;

            [results addObject:@{
                @"x": @(rect.origin.x),
                @"y": @(rect.origin.y),
                @"w": @(rect.size.width),
                @"h": @(rect.size.height),
                @"title": title,
                @"app_name": owner,
            }];
        }

        NSError* jsonErr = nil;
        NSData* data = [NSJSONSerialization dataWithJSONObject:results options:0 error:&jsonErr];
        if (jsonErr || !data) return strdup("[]");
        NSString* str = [[NSString alloc] initWithData:data encoding:NSUTF8StringEncoding];
        const char* utf8 = [str UTF8String];
        return utf8 ? strdup(utf8) : strdup("[]");
    }
}
