package org.prebid.server.spring.config.bidder;

import org.prebid.server.bidder.BidderDeps;
import org.prebid.server.bidder.amt.AmtBidder;
import org.prebid.server.json.JacksonMapper;
import org.prebid.server.spring.config.bidder.model.BidderConfigurationProperties;
import org.prebid.server.spring.config.bidder.util.BidderDepsAssembler;
import org.prebid.server.spring.env.YamlPropertySourceFactory;
import org.springframework.boot.context.properties.ConfigurationProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.PropertySource;

// PBS-Java 4.x builds the user syncer inside BidderDepsAssembler from the bidder's
// usersync config, so this configuration no longer passes a UsersyncerCreator or the
// external-url value. The AMT bidder declares no usersync block, so it has no syncer.
@Configuration
@PropertySource(value = "classpath:/bidder-config/amt.yaml", factory = YamlPropertySourceFactory.class)
public class AmtConfiguration {

    private static final String BIDDER_NAME = "amt";

    @Bean("amtConfigurationProperties")
    @ConfigurationProperties("adapters.amt")
    BidderConfigurationProperties configurationProperties() {
        return new BidderConfigurationProperties();
    }

    @Bean
    BidderDeps amtBidderDeps(BidderConfigurationProperties amtConfigurationProperties,
                             JacksonMapper mapper) {

        return BidderDepsAssembler.forBidder(BIDDER_NAME)
                .withConfig(amtConfigurationProperties)
                .bidderCreator(config -> new AmtBidder(config.getEndpoint(), mapper))
                .assemble();
    }
}
