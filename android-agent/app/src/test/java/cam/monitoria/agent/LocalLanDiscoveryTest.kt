package cam.monitoria.agent

import org.junit.Assert.*
import org.junit.Test

class LocalLanDiscoveryTest {
    @Test fun scansOnlyPrivateSubnetsAndLimitsWideNetworkTo24() {
        val hosts=LanSubnet.hosts("192.168.0.3",24)
        assertEquals(253,hosts.size)
        assertTrue(hosts.contains("192.168.0.8"))
        assertFalse(hosts.contains("192.168.0.3"))
        assertFalse(hosts.contains("192.168.1.8"))
        assertEquals(253,LanSubnet.hosts("10.7.2.3",16).size)
        assertTrue(LanSubnet.hosts("8.8.8.8",24).isEmpty())
        assertTrue(LanSubnet.hosts("169.254.2.1",24).isEmpty())
        assertTrue(LanSubnet.hosts("192.168.0.3",33).isEmpty())
    }
    @Test fun respectsNarrowSubnetsAndNetworkBoundaries() {
        val hosts=LanSubnet.hosts("192.168.0.3",25)
        assertEquals(125,hosts.size)
        assertTrue(LanSubnet.contains("192.168.0.3",25,"192.168.0.8"))
        assertFalse(LanSubnet.contains("192.168.0.3",25,"192.168.0.129"))
        assertFalse(LanSubnet.contains("192.168.0.3",24,"192.168.1.8"))
        assertEquals("192.168.0.127",LanSubnet.broadcast("192.168.0.3",25))
    }
    @Test fun rejectsMalformedAndPublicAddresses() {
        for(ip in listOf("10.2.3","10.2.3.256","192.168.0.0.3","192.168.0.-1",
            "192.168.00x.8","::1","127.0.0.1","172.32.0.5","0.0.0.0","192.168.0.8/24")) {
            assertFalse(ip,LanSubnet.privateIp(ip))
        }
        assertTrue(LanSubnet.privateIp("172.16.0.1"))
        assertTrue(LanSubnet.privateIp("172.31.255.254"))
    }
    @Test fun discoveryCandidatesNeverContainCredentials() {
        val item=LocalDeviceCandidate("192.168.0.8",listOf(554),onvif=true,rtspReplied=false)
        assertEquals("192.168.0.8 :554 • ONVIF • porta TCP",item.label())
        assertFalse(item.label().contains("admin"))
        assertFalse(item.label().contains("senha"))
        assertEquals("192.168.0.8 • ONVIF",
            LocalDeviceCandidate("192.168.0.8",emptyList(),onvif=true,rtspReplied=false).label())
    }
}
