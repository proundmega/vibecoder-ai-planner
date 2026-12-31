package com.vibecode.agent.config;

/** Test-only probe for runtime-credential environment parsing. */
public final class RuntimeCredentialEnvProbe {

    private RuntimeCredentialEnvProbe() {
    }

    public static void main(String[] args) {
        AgentConfig config = new AgentConfig();
        System.out.println("cred=" + config.getCredentialsFile());
        System.out.println("runtime=" + config.getRuntimeCredentialFile());
        System.out.println("enabled=" + config.isRuntimeCredentialsEnabled());
        System.out.println("uses=" + config.usesRuntimeCredential());
    }
}
