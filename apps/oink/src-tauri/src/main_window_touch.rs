//! Direct touch (macOS 27 touch screens) in the main window.
//!
//! How a finger reaches the app: the digitizer's touches never become NSEvents
//! in `-[NSApplication sendEvent:]`, so event monitors, `currentEvent` and
//! `pressedMouseButtons` never see one. AppKit hands each touch to gesture
//! recognizers it gathers per touch: window activation, a window drag where the
//! window's drag shape allows one, the hit view's own recognizers, and mouse
//! emulation, which sends synthesized mouseDown/Dragged/Up (or mouseCancelled)
//! straight to the hit view. WKWebView turns those into pointer events with
//! `pointerType: "mouse"`. A one-finger pan the page has not opted out of with
//! `touch-action` becomes wheel scrolling instead.
//!
//! Two things follow for the main window, whose WKWebView covers the native
//! title bar:
//!
//! - AppKit's drag shape is empty (the web view is opaque to window moves), so a
//!   finger could not move the window. A direct-touch pan recognizer on the web
//!   view takes touches that start on the empty part of the web title bar (rects
//!   the page reports) and starts the same WindowServer-side move AppKit starts
//!   for its own title bars (`_NSWindowBackgroundContentDrag`). The WindowServer
//!   then follows the finger, so no position is computed in the app.
//! - The page cannot tell a finger from a mouse. AppKit asks the same recognizer
//!   about every touch that lands on the web view, before mouse emulation sends
//!   WebKit the press it makes from that touch. At that moment the page's
//!   `__oinkTouchPress` counter is bumped. The script and the press travel to the
//!   web process over the same IPC connection, so the bump runs before that
//!   press's pointerdown is dispatched (see `src/window/touchPress.ts`).
//!
//! Mouse and trackpad input is untouched: the recognizer has no mouse buttons and
//! AppKit never asks it about a mouse press. The window move needs a private
//! AppKit method that exists on macOS 27; where it is missing nothing is
//! installed.
use std::{
    cell::RefCell,
    sync::{Mutex, OnceLock},
};

use objc2::{
    DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send,
    rc::{Retained, Weak},
    runtime::{AnyObject, NSObject, NSObjectProtocol, ProtocolObject},
    sel,
};
use objc2_app_kit::{
    NSEventModifierFlags, NSGestureRecognizer, NSGestureRecognizerDelegate, NSGestureRecognizerState,
    NSPanGestureRecognizer, NSTouch, NSTouchTypeMask, NSView, NSWindow, NSWindowStyleMask,
};
use objc2_foundation::{NSPoint, NSRect, NSString};
use objc2_web_kit::WKWebView;
use tauri::WebviewWindow;

/// A rectangle in the page's CSS pixels: x, y (from the top left), width, height.
pub type PageRect = [f64; 4];

/// Where a finger may move the window: inside an area and outside every hole.
#[derive(Default)]
struct TitleRegion {
    areas: Vec<PageRect>,
    holes: Vec<PageRect>,
}

impl TitleRegion {
    fn contains(&self, x: f64, y: f64) -> bool {
        let inside = |r: &PageRect| x >= r[0] && x < r[0] + r[2] && y >= r[1] && y < r[1] + r[3];
        self.areas.iter().any(inside) && !self.holes.iter().any(inside)
    }
}

static TITLE_REGION: Mutex<TitleRegion> = Mutex::new(TitleRegion { areas: Vec::new(), holes: Vec::new() });

/// The page reports its title bar's empty area after every layout change.
pub fn set_title_region(areas: Vec<PageRect>, holes: Vec<PageRect>) {
    let valid = |r: &PageRect| r.iter().all(|v| v.is_finite()) && r[2] > 0.0 && r[3] > 0.0;
    let region = TitleRegion {
        areas: areas.into_iter().filter(valid).collect(),
        holes: holes.into_iter().filter(valid).collect(),
    };
    log(&format!("title region areas={:?} holes={}", region.areas, region.holes.len()));
    *TITLE_REGION.lock().unwrap() = region;
}

/// A point in `view` (AppKit points) as the page's CSS pixel position. The web
/// view is never magnified, so one point is one CSS pixel.
fn page_point(point: NSPoint, bounds: NSRect, flipped: bool) -> (f64, f64) {
    let y = if flipped {
        point.y - bounds.origin.y
    } else {
        bounds.origin.y + bounds.size.height - point.y
    };
    (point.x - bounds.origin.x, y)
}

struct TitleTouchIvars {
    window: Weak<NSWindow>,
    view: Weak<WKWebView>,
}

define_class!(
    // SAFETY: NSObject has no subclass invariants. AppKit calls the action and
    // delegate methods on the main thread, where this object is created.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[name = "OinkTitleTouchMove"]
    #[ivars = TitleTouchIvars]
    struct TitleTouch;

    impl TitleTouch {
        #[unsafe(method(pan:))]
        fn pan(&self, recognizer: &NSPanGestureRecognizer) {
            self.begin_move(recognizer);
        }
    }

    unsafe impl NSObjectProtocol for TitleTouch {}

    unsafe impl NSGestureRecognizerDelegate for TitleTouch {
        #[unsafe(method(gestureRecognizer:shouldReceiveTouch:))]
        fn should_receive_touch(&self, _recognizer: &NSGestureRecognizer, touch: &NSTouch) -> bool {
            self.touch_began(touch)
        }

        // Mouse emulation keeps running beside the move (a tap must still reach
        // the page as a click); the title bar handles no drags of its own.
        #[unsafe(method(gestureRecognizer:shouldRecognizeSimultaneouslyWithGestureRecognizer:))]
        fn simultaneous(&self, _recognizer: &NSGestureRecognizer, _other: &NSGestureRecognizer) -> bool {
            true
        }
    }
);

impl TitleTouch {
    /// A finger just landed on the web view. Marks the press mouse emulation is
    /// about to send for it, and answers whether the finger moves the window:
    /// whether it lands on the title bar's empty area of a window a finger may move.
    fn touch_began(&self, touch: &NSTouch) -> bool {
        let (Some(window), Some(web_view)) = (self.ivars().window.load(), self.ivars().view.load()) else {
            return false;
        };
        mark_finger(&web_view);
        let view: &NSView = &web_view;
        let (x, y) = page_point(touch.locationInView(Some(view)), view.bounds(), view.isFlipped());
        let movable = window.isVisible()
            && !window.styleMask().contains(NSWindowStyleMask::FullScreen)
            && TITLE_REGION.lock().unwrap().contains(x, y);
        log(&format!("finger at page {x:.1},{y:.1} moves window: {movable}"));
        movable
    }

    fn begin_move(&self, recognizer: &NSPanGestureRecognizer) {
        if recognizer.state() != NSGestureRecognizerState::Began {
            return;
        }
        let Some(window) = self.ivars().window.load() else { return };
        // AppKit's own title-bar touch drag passes the location in window
        // coordinates and the gesture's modifier flags, then the WindowServer
        // moves the window with the finger (and refuses fullscreen, sheets and
        // Control-drags itself).
        let location = recognizer.locationInView(None);
        let flags = if recognizer.respondsToSelector(sel!(modifierFlags)) {
            // SAFETY: NSGestureRecognizer.modifierFlags (macOS 26) returns NSEventModifierFlags.
            unsafe { msg_send![recognizer, modifierFlags] }
        } else {
            NSEventModifierFlags::empty()
        };
        log(&format!(
            "title move begins at {:.1},{:.1} frame {:?}",
            location.x,
            location.y,
            window.frame()
        ));
        // SAFETY: checked in `install`; the method takes an NSPoint and
        // NSEventModifierFlags and returns void.
        unsafe {
            let _: () = msg_send![&*window, _attemptTouchWindowDragFromLocation: location, modifierFlags: flags];
        }
    }
}

struct Attached {
    view: Retained<WKWebView>,
    recognizer: Retained<NSPanGestureRecognizer>,
    _target: Retained<TitleTouch>,
}

thread_local! {
    static ATTACHED: RefCell<Option<Attached>> = const { RefCell::new(None) };
}

/// Installs touch support on the main window's web view. Call on the main thread.
pub fn attach(window: &WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|webview| {
        let mtm = MainThreadMarker::new().expect("webview callback on AppKit thread");
        // SAFETY: with_webview runs on AppKit's main thread and lends the live
        // WKWebView and its NSWindow; both are retained here.
        let (view, window) = unsafe {
            (
                Retained::retain(webview.inner().cast::<WKWebView>()),
                Retained::retain(webview.ns_window().cast::<NSWindow>()),
            )
        };
        let (Some(view), Some(window)) = (view, window) else { return };
        install(mtm, view, &window);
    })
}

fn install(mtm: MainThreadMarker, view: Retained<WKWebView>, window: &NSWindow) {
    detach();
    if !window.respondsToSelector(sel!(_attemptTouchWindowDragFromLocation:modifierFlags:)) {
        log("no AppKit touch window drag on this macOS; touch support not installed");
        return;
    }
    let target = TitleTouch::alloc(mtm).set_ivars(TitleTouchIvars {
        window: Weak::new(window),
        view: Weak::from_retained(&view),
    });
    // SAFETY: NSObject's designated initializer.
    let target: Retained<TitleTouch> = unsafe { msg_send![super(target), init] };
    let target_object: &AnyObject = &target;
    // SAFETY: `pan:` is implemented by the target, which `Attached` keeps alive
    // as long as the recognizer is installed.
    let recognizer = unsafe {
        NSPanGestureRecognizer::initWithTarget_action(NSPanGestureRecognizer::alloc(mtm), Some(target_object), Some(sel!(pan:)))
    };
    // Fingers only: with no button the recognizer never takes a mouse drag, and
    // it never holds back mouse events while it waits.
    recognizer.setButtonMask(0);
    recognizer.setAllowedTouchTypes(NSTouchTypeMask::Direct);
    recognizer.setDelaysPrimaryMouseButtonEvents(false);
    recognizer.setDelaysSecondaryMouseButtonEvents(false);
    recognizer.setDelaysOtherMouseButtonEvents(false);
    if recognizer.respondsToSelector(sel!(setMaximumNumberOfTouches:)) {
        // SAFETY: NSPanGestureRecognizer.maximumNumberOfTouches (macOS 27) is an NSInteger.
        unsafe {
            let _: () = msg_send![&*recognizer, setMaximumNumberOfTouches: 1isize];
        }
    }
    recognizer.setDelegate(Some(ProtocolObject::from_ref(&*target)));
    view.addGestureRecognizer(&recognizer);
    log("touch support installed");
    ATTACHED.with(|slot| {
        *slot.borrow_mut() = Some(Attached {
            view,
            recognizer,
            _target: target,
        })
    });
}

/// Removes touch support before the main window closes.
pub fn detach() {
    if let Some(attached) = ATTACHED.with(|slot| slot.borrow_mut().take()) {
        attached.view.removeGestureRecognizer(&attached.recognizer);
    }
}

// ---------------------------------------------------------------------------
// Finger presses

/// Tells the page that the next press WebKit gets comes from this finger.
///
/// AppKit's mouse emulation hands WebKit a finger's press without going
/// through the web view's `mouseDown:`, so the press itself cannot be marked.
/// Asking this recognizer is a step every finger on the web view goes through
/// before its press.
fn mark_finger(view: &WKWebView) {
    let script = NSString::from_str(
        "window.__oinkTouchPress=(window.__oinkTouchPress|0)+1;window.__oinkTouchAt=performance.now()",
    );
    // SAFETY: a nil completion handler is allowed; called on the main thread.
    unsafe { view.evaluateJavaScript_completionHandler(&script, None) };
}

// ---------------------------------------------------------------------------
// Debug log: only written while ~/Library/Logs/Oink/touch-debug exists.

fn logging() -> bool {
    static ON: OnceLock<bool> = OnceLock::new();
    *ON.get_or_init(|| log_dir().is_some_and(|dir| dir.join("touch-debug").exists()))
}

fn log_dir() -> Option<std::path::PathBuf> {
    std::env::var_os("HOME").map(|home| std::path::Path::new(&home).join("Library/Logs/Oink"))
}

fn log(line: &str) {
    use std::io::Write as _;
    if !logging() {
        return;
    }
    let Some(path) = log_dir().map(|dir| dir.join("touch.log")) else { return };
    if std::fs::metadata(&path).is_ok_and(|meta| meta.len() > 2 << 20) {
        let _ = std::fs::remove_file(&path);
    }
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0.0, |elapsed| elapsed.as_secs_f64());
    if let Ok(mut file) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = writeln!(file, "{now:.3} {line}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use objc2_foundation::NSSize;

    fn region() -> TitleRegion {
        TitleRegion {
            areas: vec![[24.0, 24.0, 1040.0, 44.0]],
            holes: vec![[56.0, 30.0, 32.0, 32.0], [500.0, 30.0, 120.0, 32.0]],
        }
    }

    #[test]
    fn title_region_is_its_areas_minus_holes() {
        let r = region();
        assert!(r.contains(300.0, 40.0));
        assert!(r.contains(24.0, 24.0));
        // Buttons and other controls in the bar are holes.
        assert!(!r.contains(60.0, 40.0));
        assert!(!r.contains(550.0, 40.0));
        // Outside the bar: the shadow gutter and the content below.
        assert!(!r.contains(10.0, 40.0));
        assert!(!r.contains(300.0, 68.0));
        assert!(!r.contains(300.0, 300.0));
        assert!(!TitleRegion::default().contains(300.0, 40.0));
    }

    #[test]
    fn page_points_count_from_the_top_left() {
        let bounds = NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(1088.0, 728.0));
        assert_eq!(page_point(NSPoint::new(300.0, 40.0), bounds, true), (300.0, 40.0));
        assert_eq!(page_point(NSPoint::new(300.0, 688.0), bounds, false), (300.0, 40.0));
        let scrolled = NSRect::new(NSPoint::new(0.0, 10.0), NSSize::new(1088.0, 728.0));
        assert_eq!(page_point(NSPoint::new(300.0, 50.0), scrolled, true), (300.0, 40.0));
    }
}
