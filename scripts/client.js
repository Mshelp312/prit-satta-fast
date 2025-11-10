import { initializeApp } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-app.js";
import { getMessaging, getToken, onMessage } from "https://www.gstatic.com/firebasejs/12.2.1/firebase-messaging.js";

const app = initializeApp(firebaseConfig);
const messaging = getMessaging(app);

const appState = {
    setToken: (token) => localStorage.setItem(CONFIG.STORAGE_KEYS.FCM_TOKEN, token),
    getToken: () => localStorage.getItem(CONFIG.STORAGE_KEYS.FCM_TOKEN),
    getSubscriptionId: () => localStorage.getItem(CONFIG.STORAGE_KEYS.SUBSCRIPTION_ID),
    setSubscriptionId: (id) => localStorage.setItem(CONFIG.STORAGE_KEYS.SUBSCRIPTION_ID, id),
    clearSubscriptionId: () => localStorage.removeItem(CONFIG.STORAGE_KEYS.SUBSCRIPTION_ID),
    removeSubscriptionData: () => {
        localStorage.removeItem(CONFIG.STORAGE_KEYS.FCM_TOKEN);
        localStorage.removeItem(CONFIG.STORAGE_KEYS.SUBSCRIPTION_ID);
        localStorage.removeItem(CONFIG.STORAGE_KEYS.SUBSCRIBED_AT_TIMESTAMP);
    },
    getPromptAttempts: () => parseInt(localStorage.getItem(CONFIG.STORAGE_KEYS.PROMPT_ATTEMPTS) || '0', 10),
    incrementPromptAttempts: () => {
        const attempts = appState.getPromptAttempts() + 1;
        localStorage.setItem(CONFIG.STORAGE_KEYS.PROMPT_ATTEMPTS, String(attempts));
        return attempts;
    },
    resetPromptAttempts: () => localStorage.removeItem(CONFIG.STORAGE_KEYS.PROMPT_ATTEMPTS),
    getPromptLastShownTimestamp: () => localStorage.getItem(CONFIG.STORAGE_KEYS.PROMPT_LAST_SHOWN_AT),
    setPromptLastShownTimestamp: (timestamp) => localStorage.setItem(CONFIG.STORAGE_KEYS.PROMPT_LAST_SHOWN_AT, String(timestamp)),
    setPromptShownInSessionFlag: () => sessionStorage.setItem(CONFIG.STORAGE_KEYS.PROMPT_SHOWN_IN_SESSION, 'true'),
    hasPromptBeenShownInSession: () => sessionStorage.getItem(CONFIG.STORAGE_KEYS.PROMPT_SHOWN_IN_SESSION) === 'true',
    setSyncCheckedInSessionFlag: () => sessionStorage.setItem(CONFIG.STORAGE_KEYS.SYNC_CHECKED_IN_SESSION, 'true'),
    hasSyncBeenCheckedInSession: () => sessionStorage.getItem(CONFIG.STORAGE_KEYS.SYNC_CHECKED_IN_SESSION) === 'true',
    setSuppressPromptOnceFlag: () => sessionStorage.setItem(CONFIG.STORAGE_KEYS.SUPPRESS_PROMPT_ONCE, 'true'),
    hasSuppressPromptOnceFlag: () => sessionStorage.getItem(CONFIG.STORAGE_KEYS.SUPPRESS_PROMPT_ONCE) === 'true',
    clearSuppressPromptOnceFlag: () => sessionStorage.removeItem(CONFIG.STORAGE_KEYS.SUPPRESS_PROMPT_ONCE),
    getBrowserSupportStatus: () => localStorage.getItem(CONFIG.STORAGE_KEYS.BROWSER_SUPPORT_STATUS),
    setBrowserSupportStatus: (isSupported) => localStorage.setItem(CONFIG.STORAGE_KEYS.BROWSER_SUPPORT_STATUS, String(isSupported)),
    getSubscribedAtTimestamp: () => localStorage.getItem(CONFIG.STORAGE_KEYS.SUBSCRIBED_AT_TIMESTAMP),
    setSubscribedAtTimestamp: (timestamp) => localStorage.setItem(CONFIG.STORAGE_KEYS.SUBSCRIBED_AT_TIMESTAMP, timestamp),
    isTokenRenewalDue: () => {
        const subscribedAt = appState.getSubscribedAtTimestamp();
        if (!subscribedAt) return false;
        const lastSyncTimestamp = parseInt(subscribedAt, 10);
        if (isNaN(lastSyncTimestamp)) return false;
        const renewalPeriodInMillis = CONFIG.TOKEN_RENEWAL_DAYS * 24 * 60 * 60 * 1000;
        return (Date.now() - lastSyncTimestamp) > renewalPeriodInMillis;
    },
    setUserClearedFlag: () => localStorage.setItem(CONFIG.STORAGE_KEYS.IS_USER_CLEARED_IN_PAST, 'true'),
    removeUserClearedFlag: () => localStorage.removeItem(CONFIG.STORAGE_KEYS.IS_USER_CLEARED_IN_PAST),
    hasUserClearedInPast: () => localStorage.getItem(CONFIG.STORAGE_KEYS.IS_USER_CLEARED_IN_PAST) === 'true',
};

const ui = {
    prompt: Swal.mixin({
        backdrop: true,
        position: 'bottom',
        confirmButtonColor: '#2E7D32',
        cancelButtonColor: '#F44336',
    }),
};

const trackAnalyticsEvent = ({ eventName, eventLabel}) => {
    if (typeof gtag !== 'function') {
        console.warn('Google Analytics (gtag.js) not found. Cannot send event.');
        return;
    }

    const eventParams = {
        'event_category': CONFIG.ANALYTICS_EVENTS.CATEGORY,
        'event_label': eventLabel,
    };

    gtag('event', eventName, eventParams);
    console.log(`GA Event Sent: ${eventName} -> ${eventLabel}`, eventParams);
};

const browserSupportsPush = () => {
    const supports = ('Notification' in window) &&
                     ('serviceWorker' in navigator) &&
                     ('PushManager' in window) &&
                     ('indexedDB' in window);

    if (!supports) {
        if (!('Notification' in window)) console.warn("Browser Support Check: Notification API missing.");
        if (!('serviceWorker' in navigator)) console.warn("Browser Support Check: Service Worker API missing.");
        if (!('PushManager' in window)) console.warn("Browser Support Check: PushManager API missing.");
        if (!('indexedDB' in window)) console.warn("Browser Support Check: IndexedDB API missing.");
    }
    return supports;
};

const getFcmToken = async () => {
    const token = await getToken(messaging, { vapidKey: CONFIG.VAPID_KEY });
    if (!token) throw new Error("FCM token could not be generated.");
    return token;
};

const determineTokenType = (newToken, existingToken) => {
    if (!existingToken || !appState.getSubscribedAtTimestamp()) {
        return CONFIG.TOKEN_TYPES.UPGRADE;
    }

    if (existingToken && !appState.getSubscriptionId()) {
        return CONFIG.TOKEN_TYPES.RESTORE;
    }

    if (appState.hasUserClearedInPast() && existingToken && (newToken !== existingToken)) {
        return CONFIG.TOKEN_TYPES.CLEARED;
    }

    if (appState.isTokenRenewalDue()) {
        return CONFIG.TOKEN_TYPES.RENEWAL;
    }

    if (newToken !== existingToken) {
        return CONFIG.TOKEN_TYPES.REFRESH;
    }

    return null;
};

const buildSubscriptionPayload = (fcm_token, token_type, is_prompt_shown = false) => ({
    token_type,
    fcm_token,
    is_prompt_shown,
    host: window.location.hostname,
    path: window.location.pathname || '/',
    user_agent: navigator.userAgent || 'unknown',
});

const postSubscriptionToServer = async (payload) => {
    const response = await fetch(CONFIG.API_ENDPOINT, {
        method: 'POST',
        mode: 'cors',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        keepalive: true,
    });
    if (!response.ok) {
        const errorBody = await response.text();
        throw new Error(`Server responded with status ${response.status}. Body: ${errorBody}`);
    }
    const serverData = await response.json();
    if (serverData.error) {
        throw new Error(`Server-side subscription failed: ${serverData.message || serverData.error} (source: ${serverData.source || 'unknown'})`);
    }
    if (!serverData.subscription_id) {
        throw new Error('Server response validation failed: subscription_id was not returned.');
    }
    return serverData;
};

const requestNativeBrowserPermission = async () => {
    try {
        const permission = await Notification.requestPermission();
        return permission;
    } catch (error) {
        console.error("Error requesting browser notification permission:", error);
        return 'default';
    }
};

const isUserGrantedNotificationPermission = async () => {
    appState.setPromptLastShownTimestamp(Date.now());
    appState.setPromptShownInSessionFlag();
    appState.incrementPromptAttempts();

    const { value: userAccepted } = await ui.prompt.fire({
        text: CONFIG.UI_TEXT.REQUEST_PROMPT.text,
        icon: 'info',
        confirmButtonText: CONFIG.UI_TEXT.REQUEST_PROMPT.confirmButtonText,
        showCancelButton: true,
        cancelButtonText: CONFIG.UI_TEXT.REQUEST_PROMPT.cancelButtonText,
    });

    if (userAccepted) {
        console.log('User accepted request prompt.');
        const nativePermission = await requestNativeBrowserPermission();
        if (nativePermission === 'granted') {
            console.log('User granted notification permission.');
            trackAnalyticsEvent({
                eventName: CONFIG.ANALYTICS_EVENTS.PERMISSION,
                eventLabel: `accept_${nativePermission}_${appState.getPromptAttempts() || 0}`,
            });
            return true;
        } else {
            console.log('User rejected notification permission.');
            trackAnalyticsEvent({
                eventName: CONFIG.ANALYTICS_EVENTS.PERMISSION,
                eventLabel: `reject_${nativePermission}_${appState.getPromptAttempts() || 0}`,
            });
            return false;
        }
        
    } else {
        console.log('User opted out for this session.');
        trackAnalyticsEvent({
            eventName: CONFIG.ANALYTICS_EVENTS.PERMISSION,
            eventLabel: `optout_${appState.getPromptAttempts() || 0}`,
        });
        return false;
    }
};

const shouldAskForNotificationPermission = () => {
    if (appState.hasPromptBeenShownInSession()) {
        console.log('A request prompt has already been shown in this session. Not showing again.');
        return false;
    }

    if (appState.hasSuppressPromptOnceFlag()) {
        console.log('One-time prompt suppression flag is set. Not showing prompt on this page load.');
        return false;
    }

    const attempts = appState.getPromptAttempts();
    if (attempts >= CONFIG.MAX_PROMPT_ATTEMPTS) {
        console.log(`Maximum prompt attempts (${CONFIG.MAX_PROMPT_ATTEMPTS}) reached. No more prompts will be shown.`);
        return false;
    }

    const lastShownTimestamp = appState.getPromptLastShownTimestamp();
    if (lastShownTimestamp) {
        const cooldownInMillis = CONFIG.MAX_PROMPT_INTVAL * 60 * 60 * 1000;
        const timeSinceLastShown = Date.now() - parseInt(lastShownTimestamp, 10);
        if (timeSinceLastShown < cooldownInMillis) {
            console.log(`A prompt was shown within the last ${CONFIG.MAX_PROMPT_INTVAL} hours. Not showing again yet.`);
            return false;
        }
    }

    console.log('All checks passed. It is okay to show the notification prompt.');
    return true;
};

const syncSubscriptionWithServer = (tokenType, newToken, isPromptShown = false) => {
    console.log('manage subscription data in local storage');
    appState.setToken(newToken);
    appState.setSubscribedAtTimestamp(Date.now());
    appState.clearSubscriptionId();

    console.log('Building subscription data payload, and sending it to server with fire and forget approch.');
    const payload = buildSubscriptionPayload(newToken, tokenType, isPromptShown);

    postSubscriptionToServer(payload)
        .then(serverData => {
            appState.setSubscriptionId(serverData.subscription_id);
            console.log('User subscribed successfully in background.');
        })
        .catch(error => {
            console.error("User subscription request failed in background:", error);
        });

    console.log('Removing temp data from local storage.');
    appState.resetPromptAttempts();
    appState.removeUserClearedFlag();

    console.log('Optimistic state saved. Request sent to server, but Subscription will sync in background and show welcome message via notification if needed.');
    trackAnalyticsEvent({
        eventName: CONFIG.ANALYTICS_EVENTS.LIFECYCLE,
        eventLabel: tokenType,
    });

    return true;
};

const syncTokenIfNecessary = async () => {
    try {
        console.log('Getting new token, get existing token, and determine tokenType');
        const newToken = await getFcmToken();
        const existingToken = appState.getToken();
        const tokenType = determineTokenType(newToken, existingToken);

        console.log('Checking if token needs to be synced with server.');
        if (tokenType) {
            console.log('Syncing with server in background without any welcome message.');
            syncSubscriptionWithServer(tokenType, newToken, false);
        } else {
            console.log('Sync check performed: state is consistent, no sync needed.');
        }
        appState.setSyncCheckedInSessionFlag();
    } catch (error) {
        console.error("Error in subscription synchronization flow:", error);
    }
};

const askAndSubscribe = async () => {
    try {
        console.log('Timer finished. Now asking for notification permission.');
        if (await isUserGrantedNotificationPermission()) {
            const newToken = await getFcmToken();
            const tokenType = appState.hasUserClearedInPast() ? CONFIG.TOKEN_TYPES.REENTER : CONFIG.TOKEN_TYPES.FRESHER;
            syncSubscriptionWithServer(tokenType, newToken, true);
            appState.setSyncCheckedInSessionFlag();
        }
    } catch (error) {
        console.error("Error in permission/subscription flow:", error);
    }
};

const handleGrantedPermission = async () => {
    if (appState.hasSyncBeenCheckedInSession()) {
        console.log('Sync check already performed in this session. Skipping.');
        return;
    }
    await syncTokenIfNecessary();
};

const handleDeniedPermission = () => {
    if (appState.getToken()) {
        console.warn(`Permission was denied, adding user cleared flag.`);
        appState.setUserClearedFlag();
    }
    appState.setPromptShownInSessionFlag();
};

const handleDefaultPermission = async () => {
    if (appState.getToken()) {
        console.warn(`Permission was reset to default, adding user cleared flag.`);
        appState.setUserClearedFlag();
        
        if (appState.hasSuppressPromptOnceFlag()) {
            console.log('Clearing the one-time prompt suppression flag.');
            appState.clearSuppressPromptOnceFlag();
        } else {
            console.log('Setting one-time prompt suppression flag due to potential race condition.');
            appState.setSuppressPromptOnceFlag();
        }
    }

    console.log('checking if should ask for notification permission.');
    if (shouldAskForNotificationPermission()) {
        console.log(`Waiting ${CONFIG.PROMPT_DELAY_SECONDS} seconds before asking for permission.`);
        setTimeout(askAndSubscribe, CONFIG.PROMPT_DELAY_SECONDS * 1000);
    }
};

const syncStateFromIndexedDB = async () => {
    if (appState.getSubscriptionId()) {
        return;
    }
    try {
        const confirmed = await idbHelper.get('subscription_confirmed');
        if (confirmed) {
            console.log(`[Recovery] Found 'subscription_confirmed' flag in IndexedDB. Setting optimistic flag in localStorage.`);
            appState.setSubscriptionId('true');
            await idbHelper.del('subscription_confirmed');
            console.log(`[Recovery] Consumed 'subscription_confirmed' flag from IndexedDB.`);
        }
    } catch (e) {
        console.error('[Recovery] Failed to sync state from IndexedDB:', e);
    }
};

const initializeNotificationFlow = async () => {
    let supportStatus = appState.getBrowserSupportStatus();

    if (supportStatus === null) {
        console.log("First-time check for browser push support.");
        const isSupported = browserSupportsPush();
        appState.setBrowserSupportStatus(isSupported);
        supportStatus = String(isSupported);

        trackAnalyticsEvent({
            eventName: CONFIG.ANALYTICS_EVENTS.LIFECYCLE,
            eventLabel: isSupported ? 'supported' : 'unsupported',
        });
    }

    if (supportStatus === 'false') {
        console.log("Browser does not support push notifications (cached result). Halting flow.");
        return;
    }

    console.log("Browser supports push notifications (cached or just checked). Continuing flow...");

    await syncStateFromIndexedDB();

    const permission = Notification.permission;
    console.log(`Current notification permission: ${permission}`);

    switch (permission) {
        case 'granted':
            await handleGrantedPermission();
            break;
        case 'denied':
            handleDeniedPermission();
            break;
        default:
            await handleDefaultPermission();
            break;
    }

    console.info('Notification Intialization completed on client.');

};

const showInAppNotification = (promptData) => {
    ui.prompt.fire({
        title: promptData.title,
        text: promptData.body,
        confirmButtonText: promptData.confirmButtonText || 'Ok',
        showCancelButton: false,
    }).then((result) => {
        if (result.value && promptData.onclick) {
            window.location.href = promptData.onclick;
        }
    });
};

const showForegroundWelcomeMessage = () => {
    const welcomeConfig = CONFIG.WELCOME_NOTIFICATION;
    ui.prompt.fire({
        title: welcomeConfig.title,
        text: welcomeConfig.body,
        icon: 'success',
        timer: welcomeConfig.timer || 5000,
        showConfirmButton: false,
    });
};

onMessage(messaging, (payload) => {
    console.log('[Client] Foreground message received.', payload);
    const data = payload.data;

    if (data && data.action === 'verify-and-welcome') {
        console.log('[Client] Received verify-and-welcome message in foreground.');
        if (!appState.getSubscriptionId()) {
            appState.setSubscriptionId('true');
            console.log('[Client] Set optimistic subscription flag in localStorage.');
            if (data.show_notification === 'true') {
                showForegroundWelcomeMessage();
            }
        }
    } else if (data && data.prompt) {
        try {
            const promptData = JSON.parse(data.prompt);
            showInAppNotification(promptData);
        } catch (e) {
            console.error('Error parsing foreground message prompt data:', e);
        }
    }
});

const main = () => {
    try {
        const urlParams = new URLSearchParams(window.location.search);
        const clickSource = urlParams.get('track_click');

        if (clickSource) {
            console.log(`Tracking notification click from URL parameter: ${clickSource}`);
            trackAnalyticsEvent({
                eventName: CONFIG.ANALYTICS_EVENTS.ENGAGEMENT,
                eventLabel: `click_${clickSource}`,
            });

            urlParams.delete('track_click');
            const newUrl = `${window.location.pathname}?${urlParams.toString()}${window.location.hash}`;
            history.replaceState(null, '', newUrl);
        }
    } catch (error) {
        console.error("Error during initial click tracking:", error);
    }

    console.log('Waiting 1 second before initializing notification flow...');
    setTimeout(async () => {
        try {
            await initializeNotificationFlow();
        } catch (error) {
            console.error("Failed to initialize notification flow:", error);
            trackAnalyticsEvent({
                eventName: CONFIG.ANALYTICS_EVENTS.LIFECYCLE,
                eventLabel: 'init_failed',
            });
        }
    }, 1000);
};

main();