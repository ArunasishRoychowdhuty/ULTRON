/**
 * ULTRON V2 — Native Ubuntu Asynchronous OS Event Daemon
 * Streams real-time OS signals into EcosystemEventBus without polling:
 *   1. Desktop Notifications (Session D-Bus: org.freedesktop.Notifications.Notify)
 *   2. Battery / AC Power Changes (System D-Bus: org.freedesktop.UPower)
 *   3. USB Device Attach/Detach (udevadm monitor --subsystem-match=usb)
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import { agentEventBus } from "../../Ultrons.Brain/runtime/agent-event-bus.mjs";
import { onNativeOsEvent, enableNativeEventStream, runNativeAgentCommand } from "../desktop/native-client.mjs";
import { nativeParseOsEvent } from "../engines/native-fast/index.mjs";

function hasBin(bin) {
  return ["/usr/bin/" + bin, "/bin/" + bin, "/usr/sbin/" + bin, "/sbin/" + bin].some(p => fs.existsSync(p));
}

export function parseDbusNotificationBlock(rawText) {
  return nativeParseOsEvent(1, rawText);
}

export function parseUdevUsbBlock(rawText) {
  return nativeParseOsEvent(2, rawText);
}

export function parseUdevBatteryBlock(rawText) {
  return nativeParseOsEvent(3, rawText);
}

class NativeUbuntuOsEventDaemon {
  constructor() {
    this.running = false;
    this.children = new Map();
    this.unsubNative = null;
    this.stats = {
      startedAt: null,
      notifications: 0,
      batteryEvents: 0,
      usbEvents: 0,
      fileEvents: 0,
      windowEvents: 0,
      mprisEvents: 0,
      audioEvents: 0,
      networkEvents: 0,
      errors: []
    };
  }

  #handleNativeEvent(msg) {
    const ev = String(msg?.event || "").toUpperCase();
    const detail = msg?.detail && typeof msg.detail === "object" ? msg.detail : {};
    if (!ev) return;

    if (ev === "OS_FILE_EVENT") {
      this.stats.fileEvents += 1;
      const isImportant = detail.scope === "downloads" && /\.(?:pdf|zip|tar|gz|deb|AppImage|docx?|xlsx?|csv)$/i.test(String(detail.name || ""));
      agentEventBus.emitOsEvent("OS_FILE_EVENT", detail, {
        priority: isImportant ? "high" : "normal",
        dedupeKey: `file:${detail.kind}:${detail.path}`,
        dedupeWindowMs: 800
      });
    } else if (ev === "OS_WINDOW_CHANGED") {
      this.stats.windowEvents += 1;
      agentEventBus.emitOsEvent("OS_WINDOW_CHANGED", detail, {
        priority: "low",
        dedupeKey: `win:${detail.kind}:${detail.id}:${detail.title}`,
        dedupeWindowMs: 250
      });
    } else if (ev === "OS_MPRIS_EVENT") {
      this.stats.mprisEvents += 1;
      agentEventBus.emitOsEvent("OS_MPRIS_EVENT", detail, {
        priority: "low",
        dedupeKey: `mpris:${detail.sender}:${detail.playbackStatus}:${detail.title}`,
        dedupeWindowMs: 1000
      });
    } else if (ev === "OS_AUDIO_EVENT") {
      this.stats.audioEvents += 1;
      agentEventBus.emitOsEvent("OS_AUDIO_EVENT", detail, {
        priority: "low",
        dedupeKey: `audio:${detail.facility}:${detail.change}:${detail.index}`,
        dedupeWindowMs: 500
      });
    } else if (ev === "OS_NOTIFICATION") {
      this.stats.notifications += 1;
      const urgent = /battery|critical|security|error|fail|call|alarm|otp|verification/i.test(`${detail.appName} ${detail.summary} ${detail.body}`);
      agentEventBus.emitOsEvent("OS_NOTIFICATION", detail, {
        priority: urgent ? "high" : "normal",
        dedupeKey: `notif:${detail.appName}:${detail.summary}`,
        dedupeWindowMs: 5000
      });
    } else if (ev === "OS_BATTERY_EVENT") {
      this.stats.batteryEvents += 1;
      const pct = Number(detail.percent);
      const priority = Number.isFinite(pct) && pct <= 15 ? "critical" : (Number.isFinite(pct) && pct <= 25 ? "high" : "normal");
      agentEventBus.emitOsEvent("OS_BATTERY_EVENT", { ...detail, priority }, {
        priority,
        dedupeKey: `bat:${detail.percent}:${detail.onBattery}`,
        dedupeWindowMs: 10000
      });
    } else if (ev === "OS_NETWORK_EVENT") {
      this.stats.networkEvents += 1;
      agentEventBus.emitOsEvent("OS_NETWORK_EVENT", detail, {
        priority: "normal",
        dedupeKey: `net:${detail.state}`,
        dedupeWindowMs: 2000
      });
    }
  }

  start({ notifications = true, power = true, usb = true, warmNative = true } = {}) {
    if (this.running) return this.getStatus();
    this.running = true;
    this.stats.startedAt = new Date().toISOString();

    enableNativeEventStream();
    if (!this.unsubNative) {
      this.unsubNative = onNativeOsEvent(msg => this.#handleNativeEvent(msg));
    }
    if (warmNative && process.env.ULTRON_USE_LEGACY_DBUS_MONITOR !== "1") {
      void runNativeAgentCommand("nervous_status", {}, { timeoutMs: 4000 }).catch(err => {
        this.stats.errors.push(`tier1_nervous: ${err.message}`);
      });
    } else {
      if (notifications && hasBin("dbus-monitor") && process.env.DBUS_SESSION_BUS_ADDRESS) {
        this.#spawnMonitor("notifications", "dbus-monitor", [
          "--session",
          "type='method_call',interface='org.freedesktop.Notifications',member='Notify'"
        ], block => {
          const parsed = parseDbusNotificationBlock(block);
          if (!parsed) return;
          this.stats.notifications += 1;
          agentEventBus.emitOsEvent("OS_NOTIFICATION", parsed, {
            priority: parsed.priority,
            dedupeKey: `notif:${parsed.appName}:${parsed.summary}`,
            dedupeWindowMs: 5000
          });
        });
      }

      if (power && hasBin("dbus-monitor")) {
        this.#spawnMonitor("power", "dbus-monitor", [
          "--system",
          "type='signal',interface='org.freedesktop.DBus.Properties',member='PropertiesChanged',path_namespace='/org/freedesktop/UPower'"
        ], block => {
          const parsed = parseUdevBatteryBlock(block);
          if (!parsed) return;
          this.stats.batteryEvents += 1;
          agentEventBus.emitOsEvent("OS_BATTERY_EVENT", parsed, {
            priority: parsed.priority,
            dedupeKey: `bat:${parsed.percent}:${parsed.onBattery}`,
            dedupeWindowMs: 10000
          });
        });
      }
    }

    if (usb && hasBin("udevadm")) {
      this.#spawnMonitor("usb", "udevadm", ["monitor", "--udev", "--subsystem-match=usb", "--property"], block => {
        const parsed = parseUdevUsbBlock(block);
        if (!parsed) return;
        this.stats.usbEvents += 1;
        agentEventBus.emitOsEvent("OS_USB_EVENT", parsed, {
          priority: parsed.priority,
          dedupeKey: `usb:${parsed.action}:${parsed.vendor}:${parsed.model}`,
          dedupeWindowMs: 3000
        });
      }, /\r?\n\r?\n/);
    }

    return this.getStatus();
  }

  #spawnMonitor(name, bin, args, onBlock, splitRe = /\n(?=method call|signal )/) {
    try {
      const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"] });
      let buf = "";
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", chunk => {
        buf += chunk;
        const parts = buf.split(splitRe);
        if (parts.length > 1) {
          buf = parts.pop() || "";
          for (const part of parts) {
            if (part.trim()) onBlock(part);
          }
        } else if (buf.length > 8192) {
          onBlock(buf);
          buf = "";
        }
      });
      child.once("error", err => {
        this.stats.errors.push(`${name}: ${err.message}`);
        this.children.delete(name);
      });
      child.once("close", () => {
        this.children.delete(name);
      });
      this.children.set(name, child);
    } catch (err) {
      this.stats.errors.push(`${name}: ${err.message}`);
    }
  }

  stop() {
    this.running = false;
    if (this.unsubNative) {
      try { this.unsubNative(); } catch {}
      this.unsubNative = null;
    }
    for (const [, child] of this.children) {
      try { child.kill("SIGTERM"); } catch {}
    }
    this.children.clear();
    return this.getStatus();
  }

  getStatus() {
    return {
      running: this.running,
      tier1NervousStream: Boolean(this.unsubNative),
      activeMonitors: [...this.children.keys()],
      ...this.stats
    };
  }
}

export const osEventDaemon = new NativeUbuntuOsEventDaemon();
export function startOsEventDaemon(opts) { return osEventDaemon.start(opts); }
export function stopOsEventDaemon() { return osEventDaemon.stop(); }
export function getOsEventDaemonStatus() { return osEventDaemon.getStatus(); }
