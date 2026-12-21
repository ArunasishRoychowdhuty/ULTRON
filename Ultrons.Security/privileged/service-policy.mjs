export const VALID_SYSTEMD_UNIT_RE = /^[a-zA-Z0-9@_.:-]+(?:\.(?:service|socket|timer|target))?$/;
export const CORE_SECURITY_SERVICE_RE = /^(?:ufw|firewalld|nftables|iptables|apparmor|fail2ban|ssh|sshd)(?:\.service)?$/i;

export const isValidSystemdUnit = value => VALID_SYSTEMD_UNIT_RE.test(String(value || ""));
export const isCoreSecurityService = value => CORE_SECURITY_SERVICE_RE.test(String(value || ""));
