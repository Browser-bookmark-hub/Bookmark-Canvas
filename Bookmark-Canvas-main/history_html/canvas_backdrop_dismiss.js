(function (root) {
    'use strict';

    // Require the entire pointer gesture to stay on the backdrop so selecting
    // text or dragging a control out of a panel never closes it accidentally.
    root.bindCanvasBackdropDismiss = function (overlay, dismiss) {
        if (!overlay || typeof dismiss !== 'function') return;
        let pointerId = null;
        let releasedOnBackdrop = false;
        function onBackdrop(event) {
            if (event.target !== overlay) return false;
            if (overlay.localName !== 'dialog') return true;
            // Native dialogs receive both backdrop clicks and clicks on their own padding.
            const rect = overlay.getBoundingClientRect();
            return event.clientX < rect.left || event.clientX >= rect.right ||
                event.clientY < rect.top || event.clientY >= rect.bottom;
        }
        overlay.addEventListener('pointerdown', event => {
            pointerId = event.button === 0 && onBackdrop(event) ? event.pointerId : null;
            releasedOnBackdrop = false;
        });
        overlay.addEventListener('pointerup', event => {
            releasedOnBackdrop = pointerId !== null && event.pointerId === pointerId && onBackdrop(event);
            pointerId = null;
        });
        overlay.addEventListener('pointercancel', () => { pointerId = null; releasedOnBackdrop = false; });
        overlay.addEventListener('click', event => {
            const shouldDismiss = releasedOnBackdrop && event.target === overlay;
            releasedOnBackdrop = false;
            if (!shouldDismiss) return;
            event.preventDefault();
            event.stopPropagation();
            dismiss();
        });
    };
})(window);
