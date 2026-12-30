// DeckLink capture shim. Opens a capture input in v210 (10-bit YCbCr 4:2:2)
// with automatic format detection and passes the raw frames to Rust.
//
// We deliberately request YUV and never RGB: if the hardware converts to RGB,
// values below 0 % and above 100 % can be clipped before we ever see them.

#include "decklink_shim.h"

#include <atomic>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>

#if defined(_WIN32)
#include <windows.h>
#include <oleauto.h>
#include "DeckLinkAPI_h.h"
typedef BOOL dl_bool_t;
typedef BSTR dl_str_t;
#elif defined(__APPLE__)
#include <CoreFoundation/CoreFoundation.h>
#include "DeckLinkAPI.h"
typedef bool dl_bool_t;
typedef CFStringRef dl_str_t;
#else
#include "DeckLinkAPI.h"
typedef bool dl_bool_t;
typedef const char* dl_str_t;
#endif

#if defined(__has_include)
#if __has_include("DeckLinkAPIVersion.h")
#include "DeckLinkAPIVersion.h"
#endif
#endif

#ifndef STDMETHODCALLTYPE
#define STDMETHODCALLTYPE
#endif

// Desktop Video SDK 14.3 removed IDeckLinkVideoFrame::GetBytes in favour of
// IDeckLinkVideoBuffer. Pick the right path; can be forced from build.rs.
#ifndef DL_HAS_VIDEO_BUFFER
#if defined(BLACKMAGIC_DECKLINK_API_VERSION) && BLACKMAGIC_DECKLINK_API_VERSION >= 0x0e030000
#define DL_HAS_VIDEO_BUFFER 1
#else
#define DL_HAS_VIDEO_BUFFER 0
#endif
#endif

namespace {

void set_err(char* err, int32_t len, const char* msg) {
    if (err && len > 0) std::snprintf(err, (size_t)len, "%s", msg);
}

std::string to_utf8(dl_str_t s) {
    std::string out;
    if (!s) return out;
#if defined(_WIN32)
    int len = WideCharToMultiByte(CP_UTF8, 0, s, -1, nullptr, 0, nullptr, nullptr);
    if (len > 1) {
        out.resize((size_t)len - 1);
        WideCharToMultiByte(CP_UTF8, 0, s, -1, &out[0], len, nullptr, nullptr);
    }
    SysFreeString(s);
#elif defined(__APPLE__)
    char buf[512];
    if (CFStringGetCString(s, buf, sizeof buf, kCFStringEncodingUTF8)) out = buf;
    CFRelease(s);
#else
    out = s;
    std::free((void*)s);
#endif
    return out;
}

void com_init() {
#if defined(_WIN32)
    // Fails harmlessly when the thread is already initialised.
    CoInitializeEx(nullptr, COINIT_MULTITHREADED);
#endif
}

IDeckLinkIterator* create_iterator(long* result = nullptr) {
    com_init();
#if defined(_WIN32)
    IDeckLinkIterator* it = nullptr;
    HRESULT hr = CoCreateInstance(CLSID_CDeckLinkIterator, nullptr, CLSCTX_ALL, IID_IDeckLinkIterator, (void**)&it);
    if (result) *result = (long)hr;
    if (FAILED(hr)) return nullptr;
    return it;
#else
    if (result) *result = 0;
    return CreateDeckLinkIteratorInstance();
#endif
}

// Version of the installed Desktop Video driver ("" when unknown), and as a
// number (0xMMmmpp00, 0 when unknown).
std::string driver_version(int64_t* number = nullptr) {
    if (number) *number = 0;
    IDeckLinkAPIInformation* info = nullptr;
#if defined(_WIN32)
    if (FAILED(CoCreateInstance(CLSID_CDeckLinkAPIInformation, nullptr, CLSCTX_ALL, IID_IDeckLinkAPIInformation,
                                (void**)&info)))
        info = nullptr;
#else
    info = CreateDeckLinkAPIInformationInstance();
#endif
    if (!info) return "";
    std::string out;
    dl_str_t s = nullptr;
    if (info->GetString(BMDDeckLinkAPIVersion, &s) == S_OK) out = to_utf8(s);
    if (number) {
        int64_t v = 0;
        if (info->GetInt(BMDDeckLinkAPIVersion, &v) == S_OK) *number = v;
    }
    info->Release();
    return out;
}

// Returns the index-th device that has a capture input (AddRef'd), or nullptr.
IDeckLink* get_input_device(int32_t index) {
    IDeckLinkIterator* it = create_iterator();
    if (!it) return nullptr;
    IDeckLink* dev = nullptr;
    IDeckLink* found = nullptr;
    int32_t i = 0;
    while (!found && it->Next(&dev) == S_OK) {
        IDeckLinkInput* in = nullptr;
        if (dev->QueryInterface(IID_IDeckLinkInput, (void**)&in) == S_OK) {
            in->Release();
            if (i++ == index) {
                found = dev;
                continue;
            }
        }
        dev->Release();
    }
    it->Release();
    return found;
}

struct Session;

class InputCallback : public IDeckLinkInputCallback {
public:
    explicit InputCallback(Session* s) : m_session(s), m_ref(1) {}
    virtual ~InputCallback() = default;

    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, LPVOID* ppv) override {
        if (!ppv) return E_INVALIDARG;
        *ppv = nullptr;
        if (std::memcmp(&iid, &IID_IDeckLinkInputCallback, sizeof(iid)) == 0) {
            *ppv = static_cast<IDeckLinkInputCallback*>(this);
            AddRef();
            return S_OK;
        }
        return E_NOINTERFACE;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return ++m_ref; }
    ULONG STDMETHODCALLTYPE Release() override {
        ULONG r = --m_ref;
        if (r == 0) delete this;
        return r;
    }

    HRESULT STDMETHODCALLTYPE VideoInputFormatChanged(BMDVideoInputFormatChangedEvents events,
                                                      IDeckLinkDisplayMode* mode,
                                                      BMDDetectedVideoInputFormatFlags flags) override;
    HRESULT STDMETHODCALLTYPE VideoInputFrameArrived(IDeckLinkVideoInputFrame* frame,
                                                     IDeckLinkAudioInputPacket* audio) override;

private:
    Session* m_session;
    std::atomic<ULONG> m_ref;
};

struct Session {
    IDeckLink* device = nullptr;
    IDeckLinkInput* input = nullptr;
    InputCallback* callback = nullptr;
    dl_frame_cb on_frame = nullptr;
    dl_format_cb on_format = nullptr;
    void* user = nullptr;
    int32_t audio_channels = 0;
    std::atomic<bool> closing{false};
};

void report_mode(Session* s, IDeckLinkDisplayMode* mode, BMDDetectedVideoInputFormatFlags flags) {
    if (!s->on_format || !mode) return;
    dl_str_t name = nullptr;
    std::string mode_name = (mode->GetName(&name) == S_OK) ? to_utf8(name) : std::string("?");
    BMDTimeValue duration = 0;
    BMDTimeScale scale = 0;
    double fps = 0.0;
    if (mode->GetFrameRate(&duration, &scale) == S_OK && duration > 0) fps = (double)scale / (double)duration;
    int32_t depth = 0;
    if (flags & bmdDetectedVideoInput12BitDepth) depth = 12;
    else if (flags & bmdDetectedVideoInput10BitDepth) depth = 10;
    else if (flags & bmdDetectedVideoInput8BitDepth) depth = 8;
    int32_t rgb = (flags & bmdDetectedVideoInputRGB444) ? 1 : 0;
    s->on_format(s->user, mode_name.c_str(), fps, depth, rgb);
}

HRESULT InputCallback::VideoInputFormatChanged(BMDVideoInputFormatChangedEvents /*events*/,
                                               IDeckLinkDisplayMode* mode,
                                               BMDDetectedVideoInputFormatFlags flags) {
    Session* s = m_session;
    if (!mode || s->closing) return S_OK;
    // Always stay in v210, whatever the source is; the card converts RGB
    // sources to YUV for us. Restart the streams in the new mode.
    s->input->PauseStreams();
    s->input->EnableVideoInput(mode->GetDisplayMode(), bmdFormat10BitYUV,
                               bmdVideoInputEnableFormatDetection);
    s->input->FlushStreams();
    s->input->StartStreams();
    report_mode(s, mode, flags);
    return S_OK;
}

HRESULT InputCallback::VideoInputFrameArrived(IDeckLinkVideoInputFrame* frame,
                                              IDeckLinkAudioInputPacket* audio) {
    Session* s = m_session;
    if (s->closing || !s->on_frame) return S_OK;

    const int32_t* samples = nullptr;
    int32_t sample_frames = 0;
    if (audio && s->audio_channels > 0) {
        void* abytes = nullptr;
        if (audio->GetBytes(&abytes) == S_OK && abytes) {
            samples = static_cast<const int32_t*>(abytes);
            sample_frames = (int32_t)audio->GetSampleFrameCount();
        }
    }
    const int32_t ach = s->audio_channels;

    if (!frame) {
        if (samples) s->on_frame(s->user, nullptr, 0, 0, 0, 0, samples, sample_frames, ach);
        return S_OK;
    }
    if (frame->GetFlags() & bmdFrameHasNoInputSource) {
        s->on_frame(s->user, nullptr, 0, 0, 0, 1, nullptr, 0, 0);
        return S_OK;
    }
    if (frame->GetPixelFormat() != bmdFormat10BitYUV) {
        if (samples) s->on_frame(s->user, nullptr, 0, 0, 0, 0, samples, sample_frames, ach);
        return S_OK;
    }

    void* bytes = nullptr;
#if DL_HAS_VIDEO_BUFFER
    IDeckLinkVideoBuffer* buffer = nullptr;
    if (frame->QueryInterface(IID_IDeckLinkVideoBuffer, (void**)&buffer) != S_OK || !buffer) return S_OK;
    if (buffer->StartAccess(bmdBufferAccessRead) != S_OK) {
        buffer->Release();
        return S_OK;
    }
    buffer->GetBytes(&bytes);
#else
    frame->GetBytes(&bytes);
#endif

    s->on_frame(s->user, static_cast<const uint8_t*>(bytes), bytes ? (int32_t)frame->GetWidth() : 0,
                (int32_t)frame->GetHeight(), (int32_t)frame->GetRowBytes(), 0, samples, sample_frames, ach);

#if DL_HAS_VIDEO_BUFFER
    buffer->EndAccess(bmdBufferAccessRead);
    buffer->Release();
#endif
    return S_OK;
}

void destroy(Session* s) {
    if (!s) return;
    s->closing = true;
    if (s->input) {
        s->input->StopStreams();
        s->input->DisableVideoInput();
        if (s->audio_channels > 0) s->input->DisableAudioInput();
        s->input->SetCallback(nullptr);
        s->input->Release();
    }
    if (s->callback) s->callback->Release();
    if (s->device) s->device->Release();
    delete s;
}

}  // namespace

extern "C" int32_t dl_device_count(void) {
    IDeckLinkIterator* it = create_iterator();
    if (!it) return 0;
    int32_t n = 0;
    IDeckLink* dev = nullptr;
    while (it->Next(&dev) == S_OK) {
        IDeckLinkInput* in = nullptr;
        if (dev->QueryInterface(IID_IDeckLinkInput, (void**)&in) == S_OK) {
            in->Release();
            n++;
        }
        dev->Release();
    }
    it->Release();
    return n;
}

extern "C" int32_t dl_probe(char* buf, int32_t buf_len) {
    long hr = 0;
    IDeckLinkIterator* it = create_iterator(&hr);
    if (!it) {
#if defined(_WIN32)
        const unsigned long code = (unsigned long)hr;
        if (code == 0x80040154UL) {
            // The class ids belong to the SDK version this app was built with
            // (12.0); older drivers don't register them.
            set_err(buf, buf_len,
                    "Blackmagic Desktop Video is not installed, or it is older than version 12.0. "
                    "Install the latest Desktop Video from blackmagicdesign.com/support and restart the computer.");
        } else if (code == 0x80004002UL) {
            set_err(buf, buf_len,
                    "The installed Desktop Video does not offer the interface this app uses (version mismatch).");
        } else {
            char msg[200];
            std::snprintf(msg, sizeof msg, "Could not reach the Desktop Video driver (error 0x%08lX).", code);
            set_err(buf, buf_len, msg);
        }
#else
        set_err(buf, buf_len,
                "Blackmagic Desktop Video is not installed, or it is older than version 12.0. "
                "Install the latest Desktop Video from blackmagicdesign.com/support.");
#endif
        return -1;
    }
    int32_t all = 0, inputs = 0;
    IDeckLink* dev = nullptr;
    while (it->Next(&dev) == S_OK) {
        all++;
        IDeckLinkInput* in = nullptr;
        if (dev->QueryInterface(IID_IDeckLinkInput, (void**)&in) == S_OK) {
            in->Release();
            inputs++;
        }
        dev->Release();
    }
    it->Release();
    int64_t number = 0;
    const std::string version = driver_version(&number);
    const std::string driver = version.empty() ? "Desktop Video" : "Desktop Video " + version;
    char msg[300];
    // This app uses the SDK 12.0 interfaces; an older driver lists the
    // devices but doesn't offer their capture input in that form.
    if (number > 0 && number < 0x0c000000) {
        std::snprintf(msg, sizeof msg,
                      "%s is installed, but this app needs Desktop Video 12.0 or newer. Install the latest "
                      "Desktop Video from blackmagicdesign.com/support and restart the computer.",
                      driver.c_str());
    } else if (all == 0) {
        std::snprintf(msg, sizeof msg,
                      "%s is installed but sees no Blackmagic device. Check that the card or box is connected "
                      "and shows up in Desktop Video Setup; after installing a card, restart the computer.",
                      driver.c_str());
    } else if (inputs == 0) {
        std::snprintf(msg, sizeof msg,
                      "%s sees %d device(s), but none with a capture input. In Desktop Video Setup, check the "
                      "card's profile (connector mapping).",
                      driver.c_str(), (int)all);
    } else {
        std::snprintf(msg, sizeof msg, "%s, %d device(s) with a capture input.", driver.c_str(), (int)inputs);
    }
    set_err(buf, buf_len, msg);
    return all;
}

extern "C" int32_t dl_device_name(int32_t index, char* buf, int32_t buf_len) {
    IDeckLink* dev = get_input_device(index);
    if (!dev) return -1;
    dl_str_t name = nullptr;
    int32_t rc = -1;
    if (dev->GetDisplayName(&name) == S_OK) {
        std::string s = to_utf8(name);
        std::snprintf(buf, (size_t)buf_len, "%s", s.c_str());
        rc = 0;
    }
    dev->Release();
    return rc;
}

extern "C" void* dl_open(int32_t index, int32_t connection, dl_frame_cb on_frame,
                         dl_format_cb on_format, void* user, char* err, int32_t err_len) {
    Session* s = new Session();
    s->on_frame = on_frame;
    s->on_format = on_format;
    s->user = user;

    s->device = get_input_device(index);
    if (!s->device) {
        set_err(err, err_len, "DeckLink device not found. Is Blackmagic Desktop Video installed and the device connected?");
        destroy(s);
        return nullptr;
    }

    dl_bool_t supports_detection = false;
    int64_t max_audio = 2;
    IDeckLinkProfileAttributes* attrs = nullptr;
    if (s->device->QueryInterface(IID_IDeckLinkProfileAttributes, (void**)&attrs) == S_OK) {
        attrs->GetFlag(BMDDeckLinkSupportsInputFormatDetection, &supports_detection);
        attrs->GetInt(BMDDeckLinkMaximumAudioChannels, &max_audio);
        attrs->Release();
    }
    if (!supports_detection) {
        set_err(err, err_len, "This device does not support automatic input format detection (not supported yet).");
        destroy(s);
        return nullptr;
    }

    if (connection == 1 || connection == 2) {
        IDeckLinkConfiguration* cfg = nullptr;
        if (s->device->QueryInterface(IID_IDeckLinkConfiguration, (void**)&cfg) == S_OK) {
            cfg->SetInt(bmdDeckLinkConfigVideoInputConnection,
                        connection == 1 ? bmdVideoConnectionSDI : bmdVideoConnectionHDMI);
            cfg->Release();
        }
    }

    if (s->device->QueryInterface(IID_IDeckLinkInput, (void**)&s->input) != S_OK) {
        set_err(err, err_len, "Device has no capture input.");
        destroy(s);
        return nullptr;
    }

    s->callback = new InputCallback(s);
    s->input->SetCallback(s->callback);

    // Start in any mode; format detection switches to the real signal.
    if (s->input->EnableVideoInput(bmdModeHD1080i50, bmdFormat10BitYUV,
                                   bmdVideoInputEnableFormatDetection) != S_OK) {
        set_err(err, err_len,
                "Could not enable video input. Is the device in use by another application (OBS, Media Express)?");
        destroy(s);
        return nullptr;
    }
    // Embedded audio: 48 kHz, 32-bit, as many channels as the device offers (up to 16).
    // Capture works without it, so a failure here only means no audio.
    const int32_t channels = max_audio >= 16 ? 16 : (max_audio >= 8 ? 8 : 2);
    if (s->input->EnableAudioInput(bmdAudioSampleRate48kHz, bmdAudioSampleType32bitInteger,
                                   (uint32_t)channels) == S_OK) {
        s->audio_channels = channels;
    }
    if (s->input->StartStreams() != S_OK) {
        set_err(err, err_len, "Could not start capture streams.");
        destroy(s);
        return nullptr;
    }
    return s;
}

extern "C" void dl_close(void* session) {
    destroy(static_cast<Session*>(session));
}
